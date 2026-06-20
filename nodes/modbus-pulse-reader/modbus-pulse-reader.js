'use strict';

/**
 * modbus-pulse-reader
 * Reads a digital input register (coil or holding register) via Modbus TCP/RTU
 * and counts rising-edge pulses (0→1 transitions).
 * Combines Modbus polling with the S0 pulse counter logic.
 *
 * Outputs:
 *   1 — pulse event (every detected rising edge)
 *   2 — index reading (same format as s0-pulse-counter)
 */

module.exports = function (RED) {

    let ModbusRTU;
    try {
        ModbusRTU = require('modbus-serial');
    } catch (e) {
        // will report error at runtime if needed
    }

    function ModbusPulseReaderNode(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        const qid          = config.qleapId       || 'MBPULSE_001';
        const meterName    = config.meterName     || 'Modbus Pulse Reader';
        const impPerKwh    = parseFloat(config.impPerKwh) || 1000;
        const measureunit  = config.measureunit   || 'Wh';
        const whPerPulse   = 1000 / impPerKwh;

        // Connection params
        const connType     = config.connType      || 'tcp';   // 'tcp' | 'rtu'
        const host         = config.host          || '127.0.0.1';
        const tcpPort      = parseInt(config.tcpPort)  || 502;
        const comPort      = config.comPort       || 'COM1';
        const baudRate     = parseInt(config.baudRate)  || 9600;
        const unitId       = parseInt(config.unitId)    || 1;
        const register     = parseInt(config.register)  || 0;
        const regType      = config.regType       || 'coil';  // 'coil' | 'holding'
        const pollInterval = parseInt(config.pollInterval) || 1000; // ms
        const connTimeout  = parseInt(config.connTimeout)  || 2000;

        // Context persistence
        const ctxKey = 'mbpulse_' + qid.replace(/\W/g, '_');
        let totalPulses = node.context().get(ctxKey + '_pulses') || 0;
        let totalWh     = node.context().get(ctxKey + '_wh')     || 0;
        let lastBitVal  = node.context().get(ctxKey + '_bit')    || 0;

        let client    = null;
        let pollTimer = null;
        let running   = false;

        node.status({ fill: 'grey', shape: 'dot', text: `${totalPulses} imp | ${(totalWh / 1000).toFixed(3)} kWh` });

        async function connectClient() {
            if (!ModbusRTU) throw new Error('modbus-serial not installed');
            client = new ModbusRTU();
            client.setTimeout(connTimeout);

            if (connType === 'tcp') {
                await client.connectTCP(host, { port: tcpPort });
            } else {
                await client.connectRTUBuffered(comPort, {
                    baudRate, dataBits: 8, stopBits: 1, parity: 'none'
                });
            }
            client.setID(unitId);
        }

        async function poll(send) {
            if (!running) return;

            try {
                if (!client || !client.isOpen) {
                    await connectClient();
                    node.status({ fill: 'blue', shape: 'dot', text: 'connected — polling' });
                }

                let bitVal;
                if (regType === 'coil') {
                    const res = await client.readCoils(register, 1);
                    bitVal = res.data[0] ? 1 : 0;
                } else {
                    const res = await client.readHoldingRegisters(register, 1);
                    bitVal = res.data[0] ? 1 : 0;
                }

                // Rising edge detection
                if (lastBitVal === 0 && bitVal === 1) {
                    totalPulses++;
                    totalWh = totalPulses * whPerPulse;

                    node.context().set(ctxKey + '_pulses', totalPulses);
                    node.context().set(ctxKey + '_wh',     totalWh);

                    const date = new Date();
                    const id   = qid + '0015';

                    node.status({ fill: 'green', shape: 'dot', text: `${totalPulses} imp | ${(totalWh / 1000).toFixed(3)} kWh` });

                    const indexMsg = {
                        payload: {
                            readedDate:      date.toUTCString(),
                            Id:              id,
                            Value:           Math.round(totalWh),
                            Name:            meterName + ' (INDEX)',
                            Datatype:        'NUMBER',
                            Measureunit:     measureunit,
                            ParamstoreType:  'EVERY_VALUE',
                            StoreCountItems: 0,
                            isENEF:          1,
                            _pulses:         totalPulses,
                            _impPerKwh:      impPerKwh
                        },
                        topic: 'READER/' + id
                    };

                    const pulseMsg = {
                        payload: { pulse: true, pulses: totalPulses, totalWh },
                        topic: 'READER/' + qid + '/pulse'
                    };

                    send([pulseMsg, indexMsg]);
                }

                lastBitVal = bitVal;
                node.context().set(ctxKey + '_bit', lastBitVal);

            } catch (err) {
                node.warn(`ModbusPulseReader [${qid}]: ${err.message}`);
                node.status({ fill: 'red', shape: 'ring', text: err.message });
                try { if (client && client.isOpen) await client.close(); } catch (_) {}
                client = null;
            }

            if (running) {
                pollTimer = setTimeout(() => poll(send), pollInterval);
            }
        }

        node.on('input', function (msg, send, done) {
            send = send || node.send.bind(node);
            done = done || function (err) { if (err) node.error(err, msg); };

            if (msg.reset === true) {
                totalPulses = 0;
                totalWh     = 0;
                node.context().set(ctxKey + '_pulses', 0);
                node.context().set(ctxKey + '_wh',     0);
                node.status({ fill: 'yellow', shape: 'ring', text: 'Reset efectuat' });
                return done();
            }

            if (msg.setIndex !== undefined) {
                totalWh     = parseFloat(msg.setIndex) || 0;
                totalPulses = Math.round(totalWh / whPerPulse);
                node.context().set(ctxKey + '_pulses', totalPulses);
                node.context().set(ctxKey + '_wh',     totalWh);
                node.status({ fill: 'blue', shape: 'dot', text: `Index setat: ${(totalWh / 1000).toFixed(3)} kWh` });
                return done();
            }

            if (msg.stop === true) {
                running = false;
                if (pollTimer) clearTimeout(pollTimer);
                try { if (client && client.isOpen) client.close(); } catch (_) {}
                client = null;
                node.status({ fill: 'grey', shape: 'ring', text: 'Oprit' });
                return done();
            }

            // msg.start = true (or any msg) → start polling
            if (!running) {
                running = true;
                poll(send);
                node.log(`ModbusPulseReader [${qid}] polling started`);
            } else {
                node.warn('ModbusPulseReader: polling already running');
            }
            done();
        });

        node.on('close', function (done) {
            running = false;
            if (pollTimer) clearTimeout(pollTimer);
            try { if (client && client.isOpen) client.close(); } catch (_) {}
            client = null;
            done();
        });
    }

    RED.nodes.registerType('modbus-pulse-reader', ModbusPulseReaderNode);
};
