'use strict';

module.exports = function (RED) {

    function S0PulseCounterNode(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        const qid          = config.qleapId     || 'PULSE_001';
        const meterName    = config.meterName   || 'S0 Pulse Counter';
        const impPerKwh    = parseFloat(config.impPerKwh) || 1000;
        const measureunit  = config.measureunit || 'Wh';
        const whPerPulse   = 1000 / impPerKwh; // 1kWh = 1000Wh

        // Cheie unica de context per nod
        const ctxKey = 's0_' + qid.replace(/\W/g, '_');

        // Incarca indexul persistent
        let totalPulses = node.context().get(ctxKey + '_pulses') || 0;
        let totalWh     = node.context().get(ctxKey + '_wh')     || 0;

        node.status({ fill: 'grey', shape: 'dot', text: `${totalPulses} imp | ${(totalWh / 1000).toFixed(3)} kWh` });

        node.on('input', function (msg, send, done) {
            send = send || node.send.bind(node);
            done = done || function (err) { if (err) node.error(err, msg); };

            // msg.reset = true → reseteaza contorul
            if (msg.reset === true) {
                totalPulses = 0;
                totalWh     = 0;
                node.context().set(ctxKey + '_pulses', 0);
                node.context().set(ctxKey + '_wh',     0);
                node.status({ fill: 'yellow', shape: 'ring', text: 'Reset efectuat' });
                node.log(`S0 [${qid}] reset counter`);
                return done();
            }

            // msg.setIndex = Wh → seteaza indexul la o valoare cunoscuta
            if (msg.setIndex !== undefined) {
                totalWh     = parseFloat(msg.setIndex) || 0;
                totalPulses = Math.round(totalWh / whPerPulse);
                node.context().set(ctxKey + '_pulses', totalPulses);
                node.context().set(ctxKey + '_wh',     totalWh);
                node.status({ fill: 'blue', shape: 'dot', text: `Index setat: ${(totalWh / 1000).toFixed(3)} kWh` });
                return done();
            }

            // Numara pulsuri: msg.pulses = N sau 1 puls per mesaj
            const pulses = parseInt(msg.pulses) || 1;
            totalPulses += pulses;
            totalWh     = totalPulses * whPerPulse;

            // Persistenta
            node.context().set(ctxKey + '_pulses', totalPulses);
            node.context().set(ctxKey + '_wh',     totalWh);

            const date = new Date();
            const id   = qid + '0015';

            node.status({ fill: 'green', shape: 'dot', text: `${totalPulses} imp | ${(totalWh / 1000).toFixed(3)} kWh` });

            send({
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
            });

            done();
        });
    }

    RED.nodes.registerType('s0-pulse-counter', S0PulseCounterNode);
};
