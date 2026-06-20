'use strict';

/**
 * comm-alarm
 * Monitors Communication Status readings (Datatype: 'NSTATE') and triggers
 * alarms when a device goes offline or comes back online.
 *
 * Expects input messages with payload.Datatype === 'NSTATE' and payload.Value:
 *   1  = OK (connected, responding)
 *   0  = connected but no response
 *  -1  = cannot connect
 *
 * Outputs:
 *   1 — alarm active   (device went offline)
 *   2 — alarm cleared  (device came back online)
 *   3 — status summary (all monitored devices)
 */

module.exports = function (RED) {

    function CommAlarmNode(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        const alarmOnValue   = parseInt(config.alarmOnValue)   !== undefined ? parseInt(config.alarmOnValue)   : -1; // value that triggers alarm
        const clearOnValue   = parseInt(config.clearOnValue)   !== undefined ? parseInt(config.clearOnValue)   : 1;  // value that clears alarm
        const debounceCount  = parseInt(config.debounceCount)  || 1;  // consecutive bad readings before alarm
        const emitSummary    = config.emitSummary === true || config.emitSummary === 'true';

        // Map: deviceId → { status, consecutiveBad, lastSeen, alarmActive, name }
        const deviceMap = {};

        function getOrCreate(id, name) {
            if (!deviceMap[id]) {
                deviceMap[id] = {
                    id,
                    name:            name || id,
                    status:          null,
                    consecutiveBad:  0,
                    alarmActive:     false,
                    lastSeen:        null
                };
            }
            return deviceMap[id];
        }

        function updateStatus() {
            const total    = Object.keys(deviceMap).length;
            const alarming = Object.values(deviceMap).filter(d => d.alarmActive).length;
            if (alarming === 0) {
                node.status({ fill: 'green', shape: 'dot', text: `${total} device(s) OK` });
            } else {
                node.status({ fill: 'red', shape: 'ring', text: `${alarming}/${total} ALARM` });
            }
        }

        node.status({ fill: 'grey', shape: 'dot', text: 'no data' });

        node.on('input', function (msg, send, done) {
            send = send || node.send.bind(node);
            done = done || function (err) { if (err) node.error(err, msg); };

            // msg.reset = true → clear all device state
            if (msg.reset === true) {
                Object.keys(deviceMap).forEach(k => delete deviceMap[k]);
                node.status({ fill: 'grey', shape: 'dot', text: 'Reset' });
                return done();
            }

            // msg.summary = true → emit summary on output 3
            if (msg.summary === true) {
                const summary = Object.values(deviceMap).map(d => ({
                    id:          d.id,
                    name:        d.name,
                    status:      d.status,
                    alarmActive: d.alarmActive,
                    lastSeen:    d.lastSeen
                }));
                send([null, null, { payload: summary, topic: 'COMM_ALARM/summary' }]);
                return done();
            }

            const payload = msg.payload;
            if (!payload || typeof payload !== 'object') return done();

            // Accept both NSTATE messages and raw value
            const datatype = payload.Datatype || '';
            const id       = payload.Id || msg.topic || 'UNKNOWN';
            const name     = payload.Name || id;
            const value    = parseInt(payload.Value);
            const date     = payload.readedDate ? new Date(payload.readedDate) : new Date();

            if (isNaN(value)) return done();
            if (datatype && datatype !== 'NSTATE') return done(); // only process NSTATE

            const dev = getOrCreate(id, name);
            const prevStatus      = dev.status;
            const prevAlarmActive = dev.alarmActive;

            dev.status   = value;
            dev.lastSeen = date.toUTCString();

            const isOk  = value === clearOnValue;
            const isBad = value === alarmOnValue || value === 0;

            if (isBad) {
                dev.consecutiveBad++;
            } else {
                dev.consecutiveBad = 0;
            }

            const alarmShouldFire  = dev.consecutiveBad >= debounceCount;
            const alarmShouldClear = isOk && prevAlarmActive;

            if (alarmShouldClear) {
                dev.alarmActive    = false;
                dev.consecutiveBad = 0;

                node.warn(`CommAlarm: [${name}] CLEARED — status back to ${value}`);

                send([
                    null,
                    {
                        payload: {
                            id,
                            name,
                            status:    value,
                            event:     'CLEARED',
                            timestamp: date.toUTCString()
                        },
                        topic: 'COMM_ALARM/cleared'
                    },
                    null
                ]);

            } else if (alarmShouldFire && !prevAlarmActive) {
                dev.alarmActive = true;

                node.warn(`CommAlarm: [${name}] ALARM — status ${value} (${dev.consecutiveBad}x consecutive)`);

                send([
                    {
                        payload: {
                            id,
                            name,
                            status:           value,
                            consecutiveBad:   dev.consecutiveBad,
                            event:            'ALARM',
                            timestamp:        date.toUTCString()
                        },
                        topic: 'COMM_ALARM/alarm'
                    },
                    null,
                    null
                ]);
            }

            if (emitSummary) {
                const summary = Object.values(deviceMap).map(d => ({
                    id:          d.id,
                    name:        d.name,
                    status:      d.status,
                    alarmActive: d.alarmActive,
                    lastSeen:    d.lastSeen
                }));
                send([null, null, { payload: summary, topic: 'COMM_ALARM/summary' }]);
            }

            updateStatus();
            done();
        });
    }

    RED.nodes.registerType('comm-alarm', CommAlarmNode);
};
