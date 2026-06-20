'use strict';

const { exec } = require('child_process');

module.exports = function (RED) {

    function WinServiceRestartNode(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        node.serviceName = config.serviceName || '';
        node.action     = config.action || 'restart';

        node.on('input', function (msg, send, done) {
            send = send || node.send.bind(node);
            done = done || function (err) { if (err) node.error(err, msg); };

            const serviceName = msg.serviceName || node.serviceName;
            const action      = msg.action      || node.action;

            if (!serviceName) {
                node.status({ fill: 'red', shape: 'ring', text: 'Nume serviciu lipsa' });
                return done('Numele serviciului nu este configurat');
            }

            const safe = serviceName.replace(/[^a-zA-Z0-9_\-. ]/g, '');
            if (!safe) {
                node.status({ fill: 'red', shape: 'ring', text: 'Nume serviciu invalid' });
                return done('Nume serviciu invalid');
            }

            let psCmd;
            if (action === 'stop') {
                psCmd = `Stop-Service -Name '${safe}' -Force`;
            } else if (action === 'start') {
                psCmd = `Start-Service -Name '${safe}'`;
            } else {
                psCmd = `Restart-Service -Name '${safe}' -Force`;
            }

            const cmd = `powershell -NonInteractive -Command "${psCmd}"`;

            node.status({ fill: 'blue', shape: 'dot', text: `${action} ${safe}...` });

            exec(cmd, { timeout: 30000 }, function (err, stdout, stderr) {
                if (err) {
                    const errMsg = (stderr || err.message || '').trim();
                    node.status({ fill: 'red', shape: 'ring', text: `ERR: ${errMsg.slice(0, 50)}` });
                    msg.payload = { success: false, service: safe, action, error: errMsg };
                    send(msg);
                    return done(errMsg);
                }

                node.status({ fill: 'green', shape: 'dot', text: `${action} OK — ${safe}` });
                msg.payload = { success: true, service: safe, action, output: stdout.trim() };
                send(msg);
                done();
            });
        });

        node.on('close', function () {
            node.status({});
        });
    }

    RED.nodes.registerType('win-service-restart', WinServiceRestartNode);
};
