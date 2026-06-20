'use strict';

/**
 * energy-delta-calc
 * Calculates the energy delta (consumption) between two consecutive index readings.
 * Handles meter rollover automatically.
 *
 * Input:  msg.payload = { Id, Value (Wh or kWh), readedDate, ... }
 *         or msg.value = number (raw energy index)
 *         or msg.payload = number (raw energy index)
 *
 * Output: same payload enriched with:
 *         payload.delta      — energy consumed since last reading (same unit)
 *         payload.deltaWh    — delta converted to Wh
 *         payload.deltakWh   — delta converted to kWh
 *         payload.interval   — seconds between readings
 *         payload.powerW     — average power in Watts during interval
 */

module.exports = function (RED) {

    function EnergyDeltaCalcNode(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        const qid         = config.qleapId     || 'DELTA_001';
        const meterName   = config.meterName   || 'Energy Delta';
        const measureunit = config.measureunit || 'Wh';
        const maxRollover = parseFloat(config.maxRollover) || 0;   // 0 = disabled
        const emitPower   = config.emitPower === true || config.emitPower === 'true';

        const ctxKey = 'delta_' + qid.replace(/\W/g, '_');

        let lastValue = node.context().get(ctxKey + '_val');
        let lastTs    = node.context().get(ctxKey + '_ts');

        if (lastValue === undefined || lastValue === null) lastValue = null;
        if (lastTs    === undefined || lastTs    === null) lastTs    = null;

        node.status({ fill: 'grey', shape: 'dot', text: lastValue !== null ? `last: ${lastValue} ${measureunit}` : 'no data yet' });

        node.on('input', function (msg, send, done) {
            send = send || node.send.bind(node);
            done = done || function (err) { if (err) node.error(err, msg); };

            // msg.reset = true → clear stored state
            if (msg.reset === true) {
                lastValue = null;
                lastTs    = null;
                node.context().set(ctxKey + '_val', null);
                node.context().set(ctxKey + '_ts',  null);
                node.status({ fill: 'yellow', shape: 'ring', text: 'Reset efectuat' });
                node.log(`EnergyDelta [${qid}] reset`);
                return done();
            }

            // Extract value from message
            let currentValue;
            if (msg.payload && typeof msg.payload === 'object' && msg.payload.Value !== undefined) {
                currentValue = parseFloat(msg.payload.Value);
            } else if (typeof msg.payload === 'number') {
                currentValue = msg.payload;
            } else if (msg.value !== undefined) {
                currentValue = parseFloat(msg.value);
            } else {
                node.warn('EnergyDelta: no valid value in msg.payload.Value, msg.payload or msg.value');
                return done();
            }

            if (isNaN(currentValue)) {
                node.warn('EnergyDelta: value is NaN');
                return done();
            }

            const now = Date.now();
            let delta    = null;
            let interval = null;
            let powerW   = null;

            if (lastValue !== null) {
                delta = currentValue - lastValue;

                // Rollover detection
                if (delta < 0 && maxRollover > 0) {
                    delta = maxRollover - lastValue + currentValue;
                    node.log(`EnergyDelta [${qid}] rollover detected, delta corrected to ${delta}`);
                } else if (delta < 0) {
                    node.warn(`EnergyDelta [${qid}] negative delta (${delta}), skipping output. Enable maxRollover if meter resets.`);
                    lastValue = currentValue;
                    lastTs    = now;
                    node.context().set(ctxKey + '_val', lastValue);
                    node.context().set(ctxKey + '_ts',  lastTs);
                    node.status({ fill: 'yellow', shape: 'ring', text: `negative delta: ${delta}` });
                    return done();
                }

                if (lastTs !== null) {
                    interval = (now - lastTs) / 1000; // seconds
                    if (interval > 0) {
                        // Convert delta to Wh for power calculation
                        const deltaWh = measureunit === 'kWh' ? delta * 1000 : delta;
                        powerW = (deltaWh / interval) * 3600;
                    }
                }
            }

            // Persist
            lastValue = currentValue;
            lastTs    = now;
            node.context().set(ctxKey + '_val', lastValue);
            node.context().set(ctxKey + '_ts',  lastTs);

            if (delta === null) {
                node.status({ fill: 'blue', shape: 'dot', text: `first reading: ${currentValue} ${measureunit}` });
                return done(); // no output on first reading
            }

            const date     = new Date();
            const deltaWh  = measureunit === 'kWh' ? delta * 1000 : delta;
            const deltakWh = deltaWh / 1000;

            const outPayload = Object.assign(
                {},
                typeof msg.payload === 'object' ? msg.payload : {},
                {
                    readedDate:      date.toUTCString(),
                    Id:              qid + '0020',
                    Value:           Math.round(deltaWh * 1000) / 1000,
                    Name:            meterName + ' (DELTA)',
                    Datatype:        'NUMBER',
                    Measureunit:     'Wh',
                    ParamstoreType:  'EVERY_VALUE',
                    StoreCountItems: 0,
                    isENEF:          1,
                    delta:           delta,
                    deltaWh:         deltaWh,
                    deltakWh:        deltakWh,
                    interval:        interval !== null ? Math.round(interval) : null,
                    powerW:          powerW !== null ? Math.round(powerW) : null
                }
            );

            node.status({ fill: 'green', shape: 'dot', text: `Δ${delta.toFixed(3)} ${measureunit} | ${powerW !== null ? powerW.toFixed(0) + 'W' : ''}` });

            const msgs = [{ payload: outPayload, topic: 'READER/' + qid + '0020' }];

            if (emitPower && powerW !== null) {
                msgs.push({
                    payload: {
                        readedDate:      date.toUTCString(),
                        Id:              qid + '0021',
                        Value:           Math.round(powerW),
                        Name:            meterName + ' (POWER)',
                        Datatype:        'NUMBER',
                        Measureunit:     'W',
                        ParamstoreType:  'EVERY_VALUE',
                        StoreCountItems: 0,
                        isENEF:          1
                    },
                    topic: 'READER/' + qid + '0021'
                });
            }

            send(emitPower ? msgs : msgs[0]);
            done();
        });
    }

    RED.nodes.registerType('energy-delta-calc', EnergyDeltaCalcNode);
};
