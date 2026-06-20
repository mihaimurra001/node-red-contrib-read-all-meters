'use strict';

const STANDARD_BAUDS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];

function timeout(ms) {
    return new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Timeout')), ms)
    );
}
function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = function (RED) {

    let ModbusRTU;
    try {
        ModbusRTU = require('modbus-serial');
    } catch (e) {
        RED.log.warn('modbus-rtu-scanner: modbus-serial nu a fost gasit (' + e.message + ')');
    }

    function ModbusRtuScannerNode(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        const cfg = {
            comPort:      config.comPort      || 'COM1',
            baudRateMode: config.baudRateMode  || 'all',
            baudRate:     parseInt(config.baudRate)     || 9600,
            unitIdFrom:   parseInt(config.unitIdFrom)   || 1,
            unitIdTo:     parseInt(config.unitIdTo)     || 10,
            testRegister: parseInt(config.testRegister) || 0,
            testQuantity: parseInt(config.testQuantity) || 2,
            timeout:      parseInt(config.timeout)      || 500
        };

        // Flag pentru oprire anticipata
        node.scanning = false;

        node.on('input', async function (msg, send, done) {
            send = send || function() { node.send.apply(node, arguments); };
            done = done || function (err) { if (err) node.error(err, msg); };

            if (!ModbusRTU) {
                node.status({ fill: 'red', shape: 'ring', text: 'modbus-serial lipsa' });
                return done('modbus-serial not installed');
            }

            if (node.scanning) {
                node.warn('Scan deja in curs — asteptati finalizarea');
                return done();
            }

            // Permite oprire via msg.stop = true
            if (msg.stop === true) {
                node.scanning = false;
                node.status({ fill: 'grey', shape: 'ring', text: 'Oprit manual' });
                return done();
            }

            const baudRates = cfg.baudRateMode === 'all'
                ? STANDARD_BAUDS
                : [cfg.baudRate];

            const unitIdFrom = Math.max(1, Math.min(247, cfg.unitIdFrom));
            const unitIdTo   = Math.max(unitIdFrom, Math.min(247, cfg.unitIdTo));
            const unitCount  = unitIdTo - unitIdFrom + 1;
            const totalTests = baudRates.length * unitCount;

            node.scanning = true;
            const startTime = Date.now();
            const found = [];
            let tested = 0;

            node.status({ fill: 'blue', shape: 'dot', text: `Scan ${cfg.comPort} — 0/${totalTests}` });
            node.log(`Scan START: ${cfg.comPort} | bauds: ${baudRates.join(',')} | ID: ${unitIdFrom}-${unitIdTo} | total teste: ${totalTests}`);

            for (const baud of baudRates) {
                if (!node.scanning) break;

                const client = new ModbusRTU();
                let portOpen = false;

                try {
                    await Promise.race([
                        client.connectRTUBuffered(cfg.comPort, {
                            baudRate: baud,
                            dataBits: 8,
                            stopBits: 1,
                            parity: 'none'
                        }),
                        timeout(2000)
                    ]);
                    portOpen = true;
                    node.log(`Port deschis: ${cfg.comPort} @ ${baud} baud`);

                } catch (e) {
                    node.warn(`Port ${cfg.comPort} @ ${baud}: ${e.message}`);
                    tested += unitCount;
                    continue;
                }

                for (let unitId = unitIdFrom; unitId <= unitIdTo; unitId++) {
                    if (!node.scanning) break;

                    tested++;
                    client.setID(unitId);

                    try {
                        const data = await Promise.race([
                            client.readHoldingRegisters(cfg.testRegister, cfg.testQuantity),
                            timeout(cfg.timeout)
                        ]);

                        // Device gasit!
                        const result = {
                            port:      cfg.comPort,
                            baudRate:  baud,
                            unitId:    unitId,
                            registers: data.data,
                            buffer:    data.buffer.toString('hex').match(/.{2}/g).join(' ')
                        };

                        found.push(result);
                        node.log(`GASIT: ${cfg.comPort} @ ${baud} baud | ID ${unitId} | regs: [${data.data.join(', ')}]`);
                        node.status({ fill: 'green', shape: 'dot', text: `Gasit: ${baud}bd ID:${unitId} (${tested}/${totalTests})` });

                        // Output 1 — device gasit
                        send([
                            { payload: result, topic: 'SCANNER/found' },
                            null
                        ]);

                    } catch (e) {
                        // Nu raspunde — normal, continuam
                    }

                    // Status progress la fiecare 10 teste
                    if (tested % 10 === 0) {
                        node.status({ fill: 'blue', shape: 'dot', text: `${cfg.comPort} ${baud}bd — ${tested}/${totalTests} (${found.length} gasite)` });
                    }

                    await delay(50);
                }

                // Inchide portul inainte de a schimba baud rate
                if (portOpen) {
                    try {
                        if (client.isOpen) await client.close();
                    } catch (_) {}
                }

                // Pauza intre baud rates
                await delay(200);
            }

            const duration = ((Date.now() - startTime) / 1000).toFixed(1);
            node.scanning = false;

            const summary = {
                port:     cfg.comPort,
                bauds:    baudRates,
                found:    found,
                tested:   tested,
                duration: parseFloat(duration)
            };

            if (found.length > 0) {
                node.status({ fill: 'green', shape: 'dot', text: `Done: ${found.length} device(s) gasite in ${duration}s` });
            } else {
                node.status({ fill: 'yellow', shape: 'ring', text: `Done: 0 device-uri gasite in ${duration}s` });
            }

            node.log(`Scan DONE: ${tested} teste, ${found.length} gasite, ${duration}s`);

            // Output 2 — summary final
            send([
                null,
                { payload: summary, topic: 'SCANNER/done' }
            ]);

            done();
        });

        node.on('close', function () {
            node.scanning = false;
        });
    }

    RED.nodes.registerType('modbus-rtu-scanner', ModbusRtuScannerNode);
};
