'use strict';

/**
 * lora-modbus-rtu-500302
 * Enless Wireless RX MODBUS RTU 500-302 LoRa gateway receiver.
 * Converts the "LoRa - MODBUS RTU 500-302" subflow into a native Node-RED node.
 *
 * Supports:
 *   TX PULSE 600-036  (pulse counter, LoRa)
 *   TX ATEX  600-037  (pulse counter ATEX, LoRa)
 *
 * Outputs:
 *   1 — Modbus RTU request (send to Modbus node → input back into this node)
 *   2 — Data readings array (Data pulse index + Communication Status)
 *
 * Flow:
 *   [inject / timer] → [this node] ←→ [Modbus RTU node]
 *                                 ↓
 *                           [publisher]
 *
 * Buffer layout (fc:3, quantity:20 registers = 40 bytes):
 *   offset  6 –  7 : Status (uint16)
 *   offset  8 –  9 : Alarm  (uint16)
 *   offset 12 – 15 : Data1  (uint32)
 *   offset 18 – 21 : Data2  (uint32)
 *   offset 24 – 27 : Data3  (uint32)
 *   offset 38 – 39 : Last TX minutes ago (int16)
 */

module.exports = function (RED) {

    // Minimum lastRead threshold before "no data" check applies
    const MIN_THRESHOLD = { '600-036': 10, '600-037': 30 };

    function LoraMobusRtu500302Node(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        const modbusId       = parseInt(config.modbusId)     || 1;
        const unit           = config.unit           || '600-036';
        const qleapId        = config.qleapId        || 'ROxxxxxx';
        const regStart       = parseInt(config.regStart)     || 31003;
        const selectCh       = config.selectCh       || 'data_1';
        const indexFix       = parseFloat(config.indexFix)   || 0;
        const impCf          = parseFloat(config.impCf)      || 1;
        const lastReadLimit  = parseInt(config.lastRead)     || 60;   // minutes
        const remoteMonitor  = config.remoteMonitoring === true || config.remoteMonitoring === 'true';

        const minThreshold   = MIN_THRESHOLD[unit] || 10;

        let reconnectCount = 0;
        let reconnectTimer = null;

        node.status({ fill: 'grey', shape: 'dot', text: 'waiting' });

        // ----------------------------------------------------------------- helpers

        function makeModbusRequest() {
            return {
                topic:   'ReadPack_1',
                payload: { unitid: modbusId, fc: 3, address: regStart, quantity: 20 }
            };
        }

        function mkDataMsg(date, value) {
            return {
                payload: {
                    readedDate:      date.toUTCString(),
                    Id:              qleapId + '0003',
                    Value:           value,
                    Name:            'Data',
                    Datatype:        'NUMBER',
                    Measureunit:     'PULS',
                    ParamstoreType:  'EVERY_VALUE',
                    StoreCountItems: 0,
                    isENEF:          1
                },
                topic: 'READER/' + qleapId + '0003'
            };
        }

        function mkCommStatus(date, value) {
            return {
                payload: {
                    readedDate:      date.toUTCString(),
                    Id:              qleapId + '9999',
                    Value:           value,
                    Name:            'Communication Status',
                    Datatype:        'NUMBER',
                    Measureunit:     'STATUS',
                    ParamstoreType:  'EVERY_VALUE',
                    StoreCountItems: 0,
                    isENEF:          0
                },
                topic: 'READER/' + qleapId + '9999'
            };
        }

        function scheduleReconnect(send) {
            reconnectCount++;
            if (reconnectCount > 3) {
                // Give up — report comm failure
                reconnectCount = 0;
                const date = new Date();
                send([null, [mkCommStatus(date, 0)]]);
                node.status({ fill: 'red', shape: 'dot', text: 'No response after 3 retries' });
            } else {
                const delay = 100 + Math.random() * 900; // 100-1000 ms (matches original)
                node.status({ fill: 'yellow', shape: 'dot', text: `Reconnect ${reconnectCount}/3` });
                if (reconnectTimer) clearTimeout(reconnectTimer);
                reconnectTimer = setTimeout(() => {
                    send([makeModbusRequest(), null]);
                }, delay);
            }
        }

        // ----------------------------------------------------------------- input

        node.on('input', function (msg, send, done) {
            send = send || node.send.bind(node);
            done = done || function (err) { if (err) node.error(err, msg); };

            // ── Error from Modbus node ─────────────────────────────────────────
            if (msg.error !== undefined) {
                node.warn(`LoRa 500-302 [${qleapId}]: ${msg.error.message || msg.error}`);
                scheduleReconnect(send);
                return done();
            }

            // ── Trigger (no buffer) → emit Modbus request ─────────────────────
            if (!msg.payload || !msg.payload.buffer) {
                reconnectCount = 0;
                send([makeModbusRequest(), null]);
                node.status({ fill: 'blue', shape: 'dot', text: 'request sent' });
                return done();
            }

            // ── Modbus response with buffer ────────────────────────────────────
            const buf  = msg.payload.buffer;
            const date = new Date();

            let Last;
            try {
                Last = buf.readInt16BE(38);
            } catch (e) {
                node.warn(`LoRa 500-302 [${qleapId}]: buffer too short (${buf.length} bytes)`);
                scheduleReconnect(send);
                return done();
            }

            // Stale data check
            if (Last > lastReadLimit) {
                node.warn(`LoRa 500-302 [${qleapId}]: stale — last TX ${Last} min ago (limit ${lastReadLimit} min)`);
                scheduleReconnect(send);
                return done();
            }

            // Parse data channels
            let Data1, Data2, Data3;
            try {
                Data1 = buf.readUInt32BE(12);
                Data2 = buf.readUInt32BE(18);
                Data3 = buf.readUInt32BE(24);
            } catch (e) {
                node.warn(`LoRa 500-302 [${qleapId}]: buffer parse error — ${e.message}`);
                scheduleReconnect(send);
                return done();
            }

            let Data;
            switch (selectCh) {
                case 'data_2': Data = Data2; break;
                case 'data_3': Data = Data3; break;
                default:       Data = Data1; break;
            }

            // Remote monitoring — store last TX timestamp in global context
            if (remoteMonitor) {
                const key  = 'NodeLastTX_' + qleapId + '0000';
                const info = `NodeID_${qleapId}0000_LastTxDateTime_${Date.now()}_Model_ENLESS ${unit === '600-037' ? 'TX PULSE ATEX 600-037' : 'TX PULSE 600-036'}`;
                node.context().global.set(key, info);
            }

            // No-data check: raw pulse count is 0 after applying index offset
            if (lastReadLimit >= minThreshold && (Data + indexFix) === indexFix) {
                send([null, [mkCommStatus(date, 0)]]);
                node.status({ fill: 'red', shape: 'ring', text: 'Not OK — no pulses' });
                reconnectCount = 0;
                return done();
            }

            // Valid reading
            const value = ((Data * impCf) + indexFix).toFixed(2);

            send([null, [mkDataMsg(date, value), mkCommStatus(date, 1)]]);
            node.status({ fill: 'green', shape: 'dot', text: `OK | ${value} PULS | ${Last} min ago` });
            reconnectCount = 0;

            done();
        });

        node.on('close', function () {
            if (reconnectTimer) clearTimeout(reconnectTimer);
        });
    }

    RED.nodes.registerType('lora-modbus-rtu-500302', LoraMobusRtu500302Node);
};
