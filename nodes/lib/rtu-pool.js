'use strict';
// Pool partajat de porturi RTU — folosit de toate nodurile read-all-meters*.
// Un singur handle per port COM in tot procesul Node-RED, acces serializat.
const EventEmitter = require('events');
const poolEvents = new EventEmitter();
poolEvents.setMaxListeners(0);

const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), ms));
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Serializeaza accesul la acelasi port COM (si intre noduri / cicluri suprapuse)
const portLocks = new Map();
function withPortLock(port, fn) {
    const key = String(port).toUpperCase();
    const prev = portLocks.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    portLocks.set(key, tail);
    tail.then(() => { if (portLocks.get(key) === tail) portLocks.delete(key); });
    return run;
}

// Inchide portul indiferent de isOpen si asteapta efectiv eliberarea handle-ului (Windows)
function safeClose(client) {
    return new Promise(resolve => {
        const t = setTimeout(resolve, 1000);
        try { client.close(() => { clearTimeout(t); resolve(); }); }
        catch (_) { clearTimeout(t); resolve(); }
    }).then(() => delay(100));
}

// Deschide portul; daca timeout-ul castiga, inchide portul cand open-ul se termina tarziu (evita handle orfan)
async function openRTU(client, port, serialOpts, ms) {
    const p = client.connectRTUBuffered(port, serialOpts);
    try {
        await Promise.race([p, timeout(ms)]);
    } catch (e) {
        p.then(() => safeClose(client), () => {});
        throw e;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Pool de porturi RTU — conexiunea ramane deschisa cat timp nodul e activ
// ─────────────────────────────────────────────────────────────────────────────
const rtuPool = new Map(); // KEY(port) -> { client, baud, users:Set }
const poolKey = (port) => String(port).toUpperCase();

// Apelat DOAR sub withPortLock(port)
async function acquireRTU(owner, port, baud, ModbusRTU, connTimeout) {
    const key = poolKey(port);
    let e = rtuPool.get(key);
    if (e && e.client.isOpen && e.baud === baud) { e.users.add(owner); return e.client; }
    if (e) { rtuPool.delete(key); await safeClose(e.client); }   // baud schimbat sau port cazut → redeschide
    const client = new ModbusRTU();
    await openRTU(client, port, { baudRate: baud, dataBits: 8, stopBits: 1, parity: 'none' }, connTimeout);
    rtuPool.set(key, { client, baud, port, openedAt: new Date().toISOString(), users: new Set([owner]) });
    poolEvents.emit('change', 'opened', port);
    return client;
}

// Apelat DOAR sub withPortLock(port)
async function dropRTU(port) {
    const key = poolKey(port);
    const e = rtuPool.get(key);
    if (e) { rtuPool.delete(key); await safeClose(e.client); poolEvents.emit('change', 'dropped', port); }
}

// Elibereaza toate porturile folosite de un nod; portul se inchide cand nu-l mai foloseste nimeni
async function releaseOwner(owner) {
    for (const [key, e] of Array.from(rtuPool.entries())) {
        if (!e.users.has(owner)) continue;
        await withPortLock(key, async () => {
            const cur = rtuPool.get(key);
            if (!cur) return;
            cur.users.delete(owner);
            if (cur.users.size === 0) { rtuPool.delete(key); await safeClose(cur.client); poolEvents.emit('change', 'closed', cur.port); }
        });
    }
}

// Snapshot al porturilor deschise de un nod
function poolSnapshot(owner) {
    return Array.from(rtuPool.values())
        .filter(e => e.users.has(owner))
        .map(e => ({ port: e.port, baudRate: e.baud, open: !!e.client.isOpen, openedAt: e.openedAt, sharedWithNodes: e.users.size - 1 }));
}


module.exports = { poolEvents, withPortLock, safeClose, openRTU, acquireRTU, dropRTU, releaseOwner, poolSnapshot, poolKey };
