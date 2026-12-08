'use strict';

const nodemailer = require('nodemailer');

module.exports = function (RED) {

    function EmailAlertNode(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        node.from        = config.from || '';
        node.host        = config.host || '';
        node.port        = parseInt(config.port, 10) || 25;
        node.enableSSL   = config.enableSSL === true || config.enableSSL === 'true';
        node.ignoreCert  = config.ignoreCert === true || config.ignoreCert === 'true';
        node.to          = config.to || '';
        node.subject     = config.subject || '';
        node.minInterval = parseInt(config.minInterval, 10) || 0;   // secunde intre mailuri

        const username = (node.credentials && node.credentials.username) || '';
        const password = (node.credentials && node.credentials.password) || '';

        // enableSSL: port 465 -> TLS implicit; alt port -> STARTTLS obligatoriu
        const implicitTLS = node.enableSSL && node.port === 465;
        const transportOpts = {
            host: node.host,
            port: node.port,
            secure: implicitTLS,
            requireTLS: node.enableSSL && !implicitTLS,
            ignoreTLS: !node.enableSSL,
            tls: { rejectUnauthorized: !node.ignoreCert },
            connectionTimeout: 15000,
            greetingTimeout: 15000,
            socketTimeout: 30000
        };
        if (username) transportOpts.auth = { user: username, pass: password };

        const transporter = node.host ? nodemailer.createTransport(transportOpts) : null;
        let lastSent = 0;

        node.status({});

        node.on('input', function (msg, send, done) {
            send = send || node.send.bind(node);
            done = done || function (err) { if (err) node.error(err, msg); };

            if (!transporter) {
                node.status({ fill: 'red', shape: 'ring', text: 'Host SMTP lipsa' });
                return done('Host-ul SMTP nu este configurat');
            }

            const to      = msg.to || node.to;
            const subject = msg.topic || node.subject || 'Alerta Node-RED';
            if (!to) {
                node.status({ fill: 'red', shape: 'ring', text: 'Destinatar lipsa' });
                return done('Destinatarul (To) nu este configurat');
            }

            const now = Date.now();
            if (node.minInterval > 0 && now - lastSent < node.minInterval * 1000) {
                const left = Math.ceil((node.minInterval * 1000 - (now - lastSent)) / 1000);
                node.status({ fill: 'yellow', shape: 'ring', text: `ignorat (anti-spam, ${left}s)` });
                return done();
            }

            let body = msg.payload;
            if (body === undefined || body === null) body = '';
            if (typeof body === 'object' && !Buffer.isBuffer(body)) body = JSON.stringify(body, null, 2);
            body = String(body);

            const mail = {
                from: msg.from || node.from || username,
                to,
                cc: msg.cc,
                bcc: msg.bcc,
                subject
            };
            if (msg.html) mail.html = msg.html;
            if (msg.html && body) mail.text = body;
            else if (!msg.html) mail.text = body;
            if (Array.isArray(msg.attachments)) mail.attachments = msg.attachments;

            node.status({ fill: 'blue', shape: 'dot', text: 'trimit...' });

            transporter.sendMail(mail, function (err, info) {
                if (err) {
                    const errMsg = err.message || String(err);
                    node.status({ fill: 'red', shape: 'ring', text: `ERR: ${errMsg.slice(0, 50)}` });
                    msg.email = { success: false, to, subject, error: errMsg };
                    send(msg);
                    return done(errMsg);
                }

                lastSent = Date.now();
                node.status({ fill: 'green', shape: 'dot', text: `trimis ${new Date().toLocaleTimeString()}` });
                msg.email = { success: true, to, subject, messageId: info.messageId, response: info.response };
                send(msg);
                done();
            });
        });

        node.on('close', function () {
            if (transporter) transporter.close();
        });
    }

    RED.nodes.registerType('email-alert', EmailAlertNode, {
        credentials: {
            username: { type: 'text' },
            password: { type: 'password' }
        }
    });
};
