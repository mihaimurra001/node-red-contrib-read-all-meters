'use strict';

const { exec } = require('child_process');

module.exports = function (RED) {

    function WinServiceStatusNode(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        node.serviceName = config.serviceName || '';

        node.on('input', function (msg, send, done) {
            send = send || node.send.bind(node);
            done = done || function (err) { if (err) node.error(err, msg); };

            const serviceName = msg.serviceName || node.serviceName;

            if (!serviceName) {
                node.status({ fill: 'red', shape: 'ring', text: 'Nume serviciu lipsa' });
                return done('Numele serviciului nu este configurat');
            }

            const safe = serviceName.replace(/[^a-zA-Z0-9_\-. ]/g, '');
            if (!safe) {
                node.status({ fill: 'red', shape: 'ring', text: 'Nume serviciu invalid' });
                return done('Nume serviciu invalid');
            }

            const psCmd = `$s = Get-Service -Name '${safe}' -ErrorAction Stop; ` +
                          `Write-Output ($s.Status.ToString() + '|' + $s.StartType.ToString() + '|' + $s.DisplayName)`;
            const cmd = `powershell -NonInteractive -NoProfile -Command "${psCmd}"`;

            node.status({ fill: 'blue', shape: 'dot', text: `verific ${safe}...` });

            exec(cmd, { timeout: 30000 }, function (err, stdout, stderr) {
                const checkedAt = new Date().toISOString();

                if (err) {
                    const errMsg = (stderr || err.message || '').trim();
                    const notFound = /Cannot find any service|NoServiceFoundForGivenName/i.test(errMsg);
                    node.status({ fill: 'red', shape: 'ring', text: notFound ? `${safe}: inexistent` : `ERR: ${errMsg.slice(0, 50)}` });
                    msg.serviceStatus = {
                        service: safe, running: false, status: notFound ? 'NotFound' : 'Error',
                        error: errMsg, checkedAt
                    };
                    send([null, msg]);
                    return done();
                }

                const [status, startType, displayName] = stdout.trim().split('|');
                const running = status === 'Running';

                node.status({
                    fill: running ? 'green' : 'red',
                    shape: running ? 'dot' : 'ring',
                    text: `${safe}: ${status} (${new Date().toLocaleTimeString()})`
                });
                msg.serviceStatus = { service: safe, displayName, running, status, startType, checkedAt };
                send(running ? [msg, null] : [null, msg]);
                done();
            });
        });

        node.on('close', function () {
            node.status({});
        });
    }

    RED.nodes.registerType('win-service-status', WinServiceStatusNode);
};
