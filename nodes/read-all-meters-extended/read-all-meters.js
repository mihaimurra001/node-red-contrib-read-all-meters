'use strict';

const fs = require('fs');
const { poolEvents, withPortLock, acquireRTU, dropRTU, releaseOwner, poolSnapshot, poolKey } = require('../lib/rtu-pool');

// ─────────────────────────────────────────────────────────────────────────────
// CSV parser simplu (header row required)
// ─────────────────────────────────────────────────────────────────────────────
function parseCSV(content) {
    const lines = content.split(/\r?\n/).filter(l => l.trim() !== '');
    if (lines.length < 2) return [];
    const headers = lines[0].split(',').map(h => h.trim());
    return lines.slice(1).map(line => {
        const values = line.split(',').map(v => v.trim());
        const obj = {};
        headers.forEach((h, i) => { obj[h] = values[i] !== undefined ? values[i] : ''; });
        return obj;
    }).filter(d => d.QLeapId); // skip empty rows
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────
function mkR(date, id, value, name, unit, paramstore, storeCount, isENEF) {
    return {
        payload: {
            readedDate: date.toUTCString(),
            Id: id,
            Value: value,
            Name: name,
            Datatype: 'NUMBER',
            Measureunit: unit,
            ParamstoreType: paramstore,
            StoreCountItems: storeCount,
            isENEF: isENEF
        },
        topic: 'READER/' + id
    };
}
// Communication Status — Datatype NSTATE, isENEF 0
// Value: 1 = OK, 0 = echipament nu raspunde (conectat dar fara date), -1 = nu s-a putut conecta
function mkStatus(date, qid, value) {
    const id = qid + '9999';
    return {
        payload: {
            readedDate: date.toUTCString(),
            Id: id,
            Value: value,
            Name: 'Communication Status',
            Datatype: 'NSTATE',
            Measureunit: 'STATUS',
            ParamstoreType: 'EVERY_VALUE',
            StoreCountItems: 0,
            isENEF: 0
        },
        topic: 'READER/' + id
    };
}
function timeout(ms) {
    return new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), ms));
}
function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// ─────────────────────────────────────────────────────────────────────────────
// TCP Pack Parsers — retun flat array de reading objects
// ─────────────────────────────────────────────────────────────────────────────
function PAC3XXXReadPack(buf, packType, q, date) {
    if (packType === 'ReadPack_1') {
        return [
            mkR(date, q + '0001', +buf.readFloatBE(0).toFixed(2), 'L1-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0002', +buf.readFloatBE(4).toFixed(2), 'L2-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0003', +buf.readFloatBE(8).toFixed(2), 'L3-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0004', +buf.readFloatBE(12).toFixed(2), 'L1-L2 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0005', +buf.readFloatBE(16).toFixed(2), 'L2-L3 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0006', +buf.readFloatBE(20).toFixed(2), 'L3-L1 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0007', +buf.readFloatBE(24).toFixed(2), 'L1 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0008', +buf.readFloatBE(28).toFixed(2), 'L2 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0009', +buf.readFloatBE(32).toFixed(2), 'L3 Current', 'A', 'EVERY_VALUE', 0, 1)
        ];
    }
    if (packType === 'ReadPack_2') {
        return [
            mkR(date, q + '0010', +(buf.readFloatBE(16) * 1000).toFixed(2), 'Apparent power', 'VA', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0011', +(buf.readFloatBE(20) * 1000).toFixed(2), 'Active power', 'W', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0012', +(buf.readFloatBE(24) * 1000).toFixed(2), 'Reactive power', 'var', 'EVERY_VALUE', 1, 0),
            mkR(date, q + '0013', +buf.readFloatBE(28).toFixed(2), 'Power factor', 'pf', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0014', +buf.readFloatBE(0).toFixed(2), 'Frequency', 'Hz', 'EVERY_VALUE', 0, 1)
        ];
    }
    if (packType === 'ReadPack_3') {
        return [
            mkR(date, q + '0015', +Number(buf.readDoubleBE(0).toFixed(0)),  'Imported Active Energy (INDEX)', 'Wh', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0016', +Number(buf.readDoubleBE(16).toFixed(0)), 'Exported Active Energy (INDEX)', 'Wh', 'EVERY_VALUE', 0, 1)
        ];
    }
    return [];
}

function UMG96RMReadPackTCP(buf, packType, q, date) {
    if (packType === 'ReadPack_1') {
        const PFTot = (buf.readFloatBE(88) + buf.readFloatBE(92) + buf.readFloatBE(96)) / 3;
        return [
            mkR(date, q + '0000', 0, 'Alarm', 'ERROR', 'ON_CHANGE', 0, 0),
            mkR(date, q + '0001', +buf.readFloatBE(0).toFixed(2), 'L1-N Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0002', +buf.readFloatBE(4).toFixed(2), 'L2-N Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0003', +buf.readFloatBE(8).toFixed(2), 'L3-N Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0004', +buf.readFloatBE(12).toFixed(2), 'L1-L2 Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0005', +buf.readFloatBE(16).toFixed(2), 'L2-L3 Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0006', +buf.readFloatBE(20).toFixed(2), 'L3-L1 Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0007', +buf.readFloatBE(24).toFixed(2), 'L1 Current', 'A', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0008', +buf.readFloatBE(28).toFixed(2), 'L2 Current', 'A', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0009', +buf.readFloatBE(32).toFixed(2), 'L3 Current', 'A', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0011', +buf.readFloatBE(52).toFixed(2), 'Active power sum', 'W', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0012', +buf.readFloatBE(84).toFixed(2), 'Reactive power sum', 'VAR', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0010', +buf.readFloatBE(68).toFixed(2), 'Apparent power sum', 'VA', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0013', +PFTot.toFixed(2), 'Power factor sum', 'pf', 'EVERY_VALUE', 0, 0)
        ];
    }
    if (packType === 'ReadPack_2') {
        return [
            mkR(date, q + '0015', +buf.readFloatBE(12), 'Total active power (Index)', 'Wh', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0016', +buf.readFloatBE(76), 'Total reactive power', 'VARh', 'EVERY_VALUE', 0, 1)
        ];
    }
    return [];
}

// ─────────────────────────────────────────────────────────────────────────────
// RTU Pack Parsers
// ─────────────────────────────────────────────────────────────────────────────
function UPT210ReadPack(buf, packType, q, date) {
    if (packType === 'ReadPack_1') {
        return [
            mkR(date, q + '0001', buf.readUInt32BE(12) / 1000, 'L1-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0002', buf.readUInt32BE(20) / 1000, 'L2-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0003', buf.readUInt32BE(28) / 1000, 'L3-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0004', buf.readUInt32BE(36) / 1000, 'L1-L2 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0005', buf.readUInt32BE(44) / 1000, 'L2-L3 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0006', buf.readUInt32BE(52) / 1000, 'L3-L1 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0007', buf.readInt32BE(68) / 1000, 'L1 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0008', buf.readInt32BE(76) / 1000, 'L2 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0009', buf.readInt32BE(84) / 1000, 'L3 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0010', buf.readInt32BE(92) / 1000, 'Power Factor', 'pf', 'EVERY_VALUE', 0, 1)
        ];
    }
    if (packType === 'ReadPack_2') {
        const b1 = buf.readUInt16BE(96) * 281474976710656;
        const b2 = buf.readUInt16BE(98) * 4294967296;
        const b3 = buf.readUInt16BE(100) * 65536;
        const b4 = buf.readUInt16BE(102);
        return [
            mkR(date, q + '0011', buf.readInt32BE(4) / 1000, 'Apparent power', 'VA', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0012', buf.readInt32BE(36) / 1000, 'Active power', 'W', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0013', buf.readInt32BE(68) / 1000, 'Reactive power', 'var', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0015', (b1 + b2 + b3 + b4) / 1000, 'Imported active energy (INDEX)', 'Wh', 'EVERY_VALUE', 0, 1)
        ];
    }
    if (packType === 'ReadPack_3') {
        return [
            mkR(date, q + '0014', buf.readUInt32BE(12) / 1000, 'Frequency', 'Hz', 'EVERY_VALUE', 0, 1)
        ];
    }
    return [];
}

function IEM3XXXReadPack(buf, packType, q, date) {
    if (packType === 'ReadPack_1') {
        return [
            mkR(date, q + '0001', +buf.readFloatBE(56).toFixed(2), 'L1-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0002', +buf.readFloatBE(60).toFixed(2), 'L2-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0003', +buf.readFloatBE(64).toFixed(2), 'L3-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0004', +buf.readFloatBE(40).toFixed(2), 'L1-L2 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0005', +buf.readFloatBE(44).toFixed(2), 'L2-L3 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0006', +buf.readFloatBE(48).toFixed(2), 'L3-L1 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0007', +buf.readFloatBE(0).toFixed(2), 'L1 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0008', +buf.readFloatBE(4).toFixed(2), 'L2 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0009', +buf.readFloatBE(8).toFixed(2), 'L3 Current', 'A', 'EVERY_VALUE', 0, 1)
        ];
    }
    if (packType === 'ReadPack_2') {
        return [
            mkR(date, q + '0010', +(buf.readFloatBE(32) * 1000).toFixed(2), 'Apparent power', 'VA', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0011', +(buf.readFloatBE(0) * 1000).toFixed(2), 'Active power', 'W', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0012', +(buf.readFloatBE(16) * 1000).toFixed(2), 'Reactive power', 'var', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0013', +buf.readFloatBE(48).toFixed(2), 'Power factor', 'pf', 'EVERY_VALUE', 0, 1)
        ];
    }
    if (packType === 'ReadPack_3') {
        return [mkR(date, q + '0014', +buf.readFloatBE(0).toFixed(2), 'Frequency', 'Hz', 'EVERY_VALUE', 0, 1)];
    }
    if (packType === 'ReadPack_4') {
        return [mkR(date, q + '0015', Number(buf.readBigInt64BE(0)), 'Imported Active Energy (INDEX)', 'Wh', 'EVERY_VALUE', 0, 1)];
    }
    return [];
}

function PM7XXReadPack(buf, packType, q, date) {
    if (packType === 'ReadPack_1') {
        return [
            mkR(date, q + '0007', +buf.readFloatBE(68).toFixed(2), 'L1 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0008', +buf.readFloatBE(72).toFixed(2), 'L2 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0009', +buf.readFloatBE(76).toFixed(2), 'L3 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0010', +(buf.readFloatBE(16) * 1000).toFixed(2), 'Apparent power', 'VA', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0011', +(buf.readFloatBE(12) * 1000).toFixed(2), 'Active power', 'W', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0012', +(buf.readFloatBE(20) * 1000).toFixed(2), 'Reactive power', 'var', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0013', +buf.readFloatBE(24).toFixed(2), 'Power factor', 'pf', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0014', +buf.readFloatBE(40).toFixed(2), 'Frequency', 'Hz', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0015', +(buf.readFloatBE(4) * 1000).toFixed(2), 'Imported Active Energy (INDEX)', 'Wh', 'EVERY_VALUE', 0, 1)
        ];
    }
    if (packType === 'ReadPack_2') {
        return [
            mkR(date, q + '0001', +buf.readFloatBE(12).toFixed(2), 'L1-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0002', +buf.readFloatBE(16).toFixed(2), 'L2-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0003', +buf.readFloatBE(20).toFixed(2), 'L3-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0004', +buf.readFloatBE(0).toFixed(2), 'L1-L2 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0005', +buf.readFloatBE(4).toFixed(2), 'L2-L3 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0006', +buf.readFloatBE(8).toFixed(2), 'L3-L1 Voltage', 'V', 'EVERY_VALUE', 0, 1)
        ];
    }
    return [];
}

function PM2XXXReadPack(buf, packType, q, date) {
    if (packType === 'ReadPack_1') {
        return [
            mkR(date, q + '0001', +buf.readFloatBE(56).toFixed(2), 'L1-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0002', +buf.readFloatBE(60).toFixed(2), 'L2-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0003', +buf.readFloatBE(64).toFixed(2), 'L3-N Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0004', +buf.readFloatBE(40).toFixed(2), 'L1-L2 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0005', +buf.readFloatBE(44).toFixed(2), 'L2-L3 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0006', +buf.readFloatBE(48).toFixed(2), 'L3-L1 Voltage', 'V', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0007', +buf.readFloatBE(0).toFixed(2), 'L1 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0008', +buf.readFloatBE(4).toFixed(2), 'L2 Current', 'A', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0009', +buf.readFloatBE(8).toFixed(2), 'L3 Current', 'A', 'EVERY_VALUE', 0, 1)
        ];
    }
    if (packType === 'ReadPack_2') {
        return [
            mkR(date, q + '0010', +(buf.readFloatBE(32) * 1000).toFixed(2), 'Apparent power', 'VA', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0011', +(buf.readFloatBE(0) * 1000).toFixed(2), 'Active power', 'W', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0012', +(buf.readFloatBE(16) * 1000).toFixed(2), 'Reactive power', 'var', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0013', +buf.readFloatBE(48).toFixed(2), 'Power factor', 'pf', 'EVERY_VALUE', 0, 1)
        ];
    }
    if (packType === 'ReadPack_3') {
        return [mkR(date, q + '0014', +buf.readFloatBE(0).toFixed(2), 'Frequency', 'Hz', 'EVERY_VALUE', 0, 1)];
    }
    if (packType === 'ReadPack_4') {
        return [mkR(date, q + '0015', Number(buf.readBigInt64BE(0)), 'Imported Active Energy (INDEX)', 'Wh', 'EVERY_VALUE', 0, 1)];
    }
    return [];
}

function PM5XXXReadPack(buf, packType, q, date) {
    // Same register layout as PM2XXX
    return PM2XXXReadPack(buf, packType, q, date);
}

function UMG96RMReadPackRTU(buf, packType, q, date) {
    if (packType === 'ReadPack_1') {
        const PFTot = (buf.readFloatBE(88) + buf.readFloatBE(92) + buf.readFloatBE(96)) / 3;
        return [
            mkR(date, q + '0000', 0, 'Alarm', 'ERROR', 'ON_CHANGE', 0, 0),
            mkR(date, q + '0001', +buf.readFloatBE(0).toFixed(2), 'L1-N Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0002', +buf.readFloatBE(4).toFixed(2), 'L2-N Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0003', +buf.readFloatBE(8).toFixed(2), 'L3-N Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0004', +buf.readFloatBE(12).toFixed(2), 'L1-L2 Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0005', +buf.readFloatBE(16).toFixed(2), 'L2-L3 Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0006', +buf.readFloatBE(20).toFixed(2), 'L3-L1 Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0007', +buf.readFloatBE(24).toFixed(2), 'L1 Current', 'A', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0008', +buf.readFloatBE(28).toFixed(2), 'L2 Current', 'A', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0009', +buf.readFloatBE(32).toFixed(2), 'L3 Current', 'A', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0011', +buf.readFloatBE(52).toFixed(2), 'Active power sum', 'W', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0012', +buf.readFloatBE(84).toFixed(2), 'Reactive power sum', 'VAR', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0010', +buf.readFloatBE(68).toFixed(2), 'Apparent power sum', 'VA', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0013', +PFTot.toFixed(2), 'Power factor sum', 'pf', 'EVERY_VALUE', 0, 0)
        ];
    }
    if (packType === 'ReadPack_2') {
        return [
            mkR(date, q + '0015', +buf.readFloatBE(12), 'Total active power (Index)', 'Wh', 'EVERY_VALUE', 0, 1),
            mkR(date, q + '0016', +buf.readFloatBE(76), 'Total reactive power', 'VARh', 'EVERY_VALUE', 0, 1)
        ];
    }
    return [];
}

// ─────────────────────────────────────────────────────────────────────────────
// Type 21 — Circutor CVM-NRG96 (TCP/RTU)
// ─────────────────────────────────────────────────────────────────────────────
function CvmNrg96ReadPack(buf, packType, q, date) {
    if (packType === 'ReadPack_1') {
        const VL1 = buf.readInt32BE(0);
        const AL1 = buf.readInt32BE(4);
        const VL2 = buf.readInt32BE(20);
        const AL2 = buf.readInt32BE(24);
        const VL3 = buf.readInt32BE(40);
        const AL3 = buf.readInt32BE(44);
        const kvarL3 = buf.readInt32BE(52);
        const kWIII = buf.readInt32BE(60);
        const PFIII = buf.readInt32BE(76);
        return [
            mkR(date, q + '0001', +(VL1 / 10).toFixed(1), 'L1-N Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0002', +(VL2 / 10).toFixed(1), 'L2-N Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0003', +(VL3 / 10).toFixed(1), 'L3-N Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0007', +(AL1 / 1000).toFixed(3), 'L1 Current', 'A', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0008', +(AL2 / 1000).toFixed(3), 'L2 Current', 'A', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0009', +(AL3 / 1000).toFixed(3), 'L3 Current', 'A', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0011', Number(kWIII), 'Active power', 'W', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0012', Number(kvarL3), 'Reactive power', 'var', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0013', +(PFIII / 100).toFixed(2), 'Power factor', 'pf', 'EVERY_VALUE', 0, 0)
        ];
    }
    if (packType === 'ReadPack_2') {
        const Freq = buf.readInt32BE(0);
        const V12 = buf.readInt32BE(4);
        const V23 = buf.readInt32BE(8);
        const V31 = buf.readInt32BE(12);
        return [
            mkR(date, q + '0004', +(V12 / 10).toFixed(1), 'L1-L2 Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0005', +(V23 / 10).toFixed(1), 'L2-L3 Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0006', +(V31 / 10).toFixed(1), 'L3-L1 Voltage', 'V', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0014', +(Freq / 10).toFixed(1), 'Frequency', 'Hz', 'EVERY_VALUE', 0, 0)
        ];
    }
    if (packType === 'ReadPack_3') {
        const ActEnImp = buf.readInt32BE(0);
        const kVAIII = buf.readInt32BE(12);
        return [
            mkR(date, q + '0010', Number(kVAIII), 'Apparent power', 'VA', 'EVERY_VALUE', 0, 0),
            mkR(date, q + '0015', Number(ActEnImp), 'Imported Active Energy (INDEX)', 'Wh', 'EVERY_VALUE', 0, 1)
        ];
    }
    return [];
}

// Baud rate-uri standard Modbus RTU — daca valoarea a doua din COM nu e in aceasta lista,
// se considera adresa de registru (custom single-register request)
const STANDARD_BAUD_RATES = new Set([110, 300, 600, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 115200, 128000, 256000]);

// Map: type → { fn, startAddresses, quantities }
const TCP_CONFIGS = {
    6: { fn: PAC3XXXReadPack, starts: [1, 55, 801], qtys: [64, 64, 64] },
    11: { fn: UMG96RMReadPackTCP, starts: [19000, 19054], qtys: [64, 64] },
    21: { fn: CvmNrg96ReadPack, starts: [0, 40, 48], qtys: [40, 8, 8] }
};
const RTU_CONFIGS = {
    1: { fn: UPT210ReadPack, starts: [0, 76, 136], qtys: [64, 64, 64] },
    2: { fn: IEM3XXXReadPack, starts: [2999, 3059, 3109, 3203, 3219], qtys: [60, 26, 2, 4, 4] },
    3: { fn: PM7XXReadPack, starts: [999, 1053], qtys: [42, 52] },
    4: { fn: PM2XXXReadPack, starts: [2999, 3059, 3109, 3203, 3219], qtys: [60, 26, 2, 4, 4] },
    5: { fn: PM5XXXReadPack, starts: [2999, 3059, 3109, 3203, 3219], qtys: [60, 26, 2, 4, 4] },
    6: { fn: PAC3XXXReadPack, starts: [1, 55, 801], qtys: [64, 64, 64] },
    11: { fn: UMG96RMReadPackRTU, starts: [19000, 19054], qtys: [64, 64] },
    21: { fn: CvmNrg96ReadPack, starts: [0, 40, 48], qtys: [40, 8, 8] }
};

// ─────────────────────────────────────────────────────────────────────────────
// TCP reader
// ─────────────────────────────────────────────────────────────────────────────
async function readTCPDevices(node, send, devices, date, ModbusRTU, opts) {
    const TIMEOUT = opts.tcpTimeout;
    const DELAY = opts.tcpDelay;
    const PORT = opts.tcpPort;
    const RETRY = opts.retryCount;
    const report = (m) => opts.throwOnError ? opts.logErr(m) : opts.logWarn(m);

    for (const device of devices) {
        const rawIp = device.IP || '';
        // Detectie Serial over TCP: "192.168.1.100:4001" → RTU over TCP
        // Modbus TCP standard: "192.168.1.100" → MBAP, port 502
        const colonIdx = rawIp.lastIndexOf(':');
        const isSerialOverTcp = colonIdx > 0 && colonIdx < rawIp.length - 1 && !rawIp.startsWith('[');
        const ip = isSerialOverTcp ? rawIp.substring(0, colonIdx) : rawIp;
        const tcpPort = isSerialOverTcp ? parseInt(rawIp.substring(colonIdx + 1)) : PORT;

        const unitId = parseInt(device.ModBusId);
        const qid = device.QLeapId;
        const type = parseInt(device.Type);
        const cfg = TCP_CONFIGS[type];

        if (!cfg) { report(`TCP: tip necunoscut ${type} pentru ${qid}`); continue; }

        for (let attempt = 0; attempt <= RETRY; attempt++) {
            if (attempt > 0) report(`TCP ${ip}:${unitId} retry ${attempt}/${RETRY}`);
            const client = new ModbusRTU();
            let succeeded = false;
            try {
                if (isSerialOverTcp) {
                    await Promise.race([client.connectTcpRTUBuffered(ip, tcpPort), timeout(TIMEOUT)]);
                } else {
                    await Promise.race([client.connectTCP(ip, { port: tcpPort }), timeout(TIMEOUT)]);
                }
                client.setID(unitId);

                let packsOk = 0;
                for (let i = 0; i < cfg.starts.length; i++) {
                    try {
                        const data = await Promise.race([
                            client.readHoldingRegisters(cfg.starts[i], cfg.qtys[i]),
                            timeout(TIMEOUT)
                        ]);
                        const readings = cfg.fn(data.buffer, `ReadPack_${i + 1}`, qid, date);
                        readings.forEach(r => send(r));
                        packsOk++;
                    } catch (e) {
                        report(`TCP ${ip}:${unitId} pack ${i + 1}: ${e.message}`);
                    }
                }

                if (packsOk > 0) {
                    // Conectat si date primite — status OK
                    send(mkStatus(date, qid, 1));
                    node.status({ fill: 'green', shape: 'dot', text: `TCP OK ${ip} id:${unitId}` });
                    opts.trackStat(qid, device.Name || '', true);
                    succeeded = true;
                } else if (attempt >= RETRY) {
                    // Conectat dar echipamentul nu a raspuns la niciun pack
                    report(`TCP ${ip}:${unitId} conectat dar fara date`);
                    send(mkStatus(date, qid, 0));
                    node.status({ fill: 'yellow', shape: 'ring', text: `TCP fara date ${ip}` });
                    opts.trackStat(qid, device.Name || '', false);
                }

            } catch (e) {
                // Nu s-a putut conecta deloc
                if (attempt >= RETRY) {
                    report(`TCP connect ${ip}: ${e.message}`);
                    send(mkStatus(date, qid, 0));
                    node.status({ fill: 'red', shape: 'ring', text: `TCP ERR ${ip}` });
                    opts.trackStat(qid, device.Name || '', false);
                }
            } finally {
                try { client.close(); } catch (_) { }
            }
            if (succeeded) break;
        }
        await delay(DELAY);
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// RTU reader
// ─────────────────────────────────────────────────────────────────────────────
// Port + baud necesar pentru un device RTU (null daca nu e RTU)
function rtuPortAndBaud(device, defaultBaud) {
    if (!device || !device.COM || !device.ModBusId) return null;
    const parts = String(device.COM).trim().split(/\s+/);
    if (!parts[0]) return null;
    const v = parts.length >= 2 ? parseInt(parts[1]) : NaN;
    const baud = (!isNaN(v) && STANDARD_BAUD_RATES.has(v)) ? v : defaultBaud; // valoare nestandard = registru custom → baud default
    return { port: parts[0], baud };
}

async function readRTUDevices(node, send, devices, date, ModbusRTU, opts) {
    const TIMEOUT = opts.rtuTimeout;
    const DELAY = opts.rtuDelay;
    const DEFAULT_BAUD = opts.rtuBaudRate;
    const CONN_TIMEOUT = 2000;
    const RETRY = opts.retryCount;
    const report = (m) => opts.throwOnError ? opts.logErr(m) : opts.logWarn(m);

    for (const device of devices) {
        if (opts.isClosed && opts.isClosed()) return;
        const comParts = (device.COM || '').trim().split(/\s+/);
        const qid = device.QLeapId;
        const type = parseInt(device.Type);
        const unitId = parseInt(device.ModBusId);

        if (comParts.length < 1 || !comParts[0]) {
            report(`RTU: camp COM gol pentru ${qid}`);
            send(mkStatus(date, qid, 0));
            continue;
        }

        const serialPort = comParts[0];
        // Daca COM are o singura parte (ex: "COM10"), nu exista valoare a doua →
        // se sare direct la tratarea dupa type cu baud rate default
        const comValue = comParts.length >= 2 ? parseInt(comParts[1]) : NaN;

        // ── Custom single-register request ────────────────────────────────────
        // Detectat dupa COM: daca valoarea a doua exista si nu e un baud rate standard,
        // se trateaza ca adresa de registru (1-based), baud fix 38400
        if (!isNaN(comValue) && !STANDARD_BAUD_RATES.has(comValue)) {
            const regAddr = comValue - 1; // 1-based → 0-based
            if (isNaN(regAddr) || regAddr < 0) {
                report(`RTU Custom: adresa registru invalida '${comParts[1]}' pentru ${qid}`);
                send(mkStatus(date, qid, 0));
                continue;
            }

            for (let attempt = 0; attempt <= RETRY; attempt++) {
                if (attempt > 0) report(`RTU Custom ${serialPort}:${unitId} retry ${attempt}/${RETRY}`);
                let client = null, connOk = false;
                let succeeded = false;
                try {
                    client = await acquireRTU(opts.owner, serialPort, DEFAULT_BAUD, ModbusRTU, CONN_TIMEOUT);
                connOk = true;
                client.setTimeout(Math.max(50, TIMEOUT - 50));
                    client.setID(unitId);

                    try {
                        const data = await Promise.race([
                            client.readHoldingRegisters(regAddr, 2),
                            timeout(TIMEOUT)
                        ]);
                        send(mkR(date, qid + '0015', data.buffer.readFloatBE(0), 'Import Total Energy (Index)', 'Wh', 'EVERY_VALUE', 0, 1));
                        send(mkStatus(date, qid, 1));
                        node.status({ fill: 'green', shape: 'dot', text: `RTU Custom OK ${serialPort} id:${unitId}` });
                        opts.trackStat(qid, device.Name || '', true);
                        succeeded = true;
                    } catch (e) {
                        if (attempt >= RETRY) {
                            report(`RTU Custom ${serialPort}:${unitId} reg ${comParts[1]}: ${e.message}`);
                            send(mkStatus(date, qid, 0));
                            node.status({ fill: 'yellow', shape: 'ring', text: `RTU Custom fara date ${serialPort}` });
                            opts.trackStat(qid, device.Name || '', false);
                        }
                    }

                } catch (e) {
                    if (attempt >= RETRY) {
                        report(`RTU Custom connect ${serialPort}: ${e.message}`);
                        send(mkStatus(date, qid, 0));
                        node.status({ fill: 'red', shape: 'ring', text: `RTU Custom ERR ${serialPort}` });
                        opts.trackStat(qid, device.Name || '', false);
                    }
                } finally {
                    if (!connOk || !client.isOpen) await dropRTU(serialPort);
                }
                if (succeeded) break;
            }

            await delay(DELAY);
            continue;
        }

        // ── Standard equipment types ──────────────────────────────────────────
        const baudRate = comValue || DEFAULT_BAUD;
        const cfg = RTU_CONFIGS[type];

        if (!cfg) { report(`RTU: tip necunoscut ${type} pentru ${qid}`); continue; }

        for (let attempt = 0; attempt <= RETRY; attempt++) {
            if (attempt > 0) report(`RTU ${serialPort}:${unitId} retry ${attempt}/${RETRY}`);
            let client = null, connOk = false;
            let succeeded = false;
            try {
                client = await acquireRTU(opts.owner, serialPort, baudRate, ModbusRTU, CONN_TIMEOUT);
                connOk = true;
                client.setTimeout(Math.max(50, TIMEOUT - 50));
                client.setID(unitId);

                let packsOk = 0;
                for (let i = 0; i < cfg.starts.length; i++) {
                    try {
                        const data = await Promise.race([
                            client.readHoldingRegisters(cfg.starts[i], cfg.qtys[i]),
                            timeout(TIMEOUT)
                        ]);
                        const readings = cfg.fn(data.buffer, `ReadPack_${i + 1}`, qid, date);
                        readings.forEach(r => send(r));
                        packsOk++;
                    } catch (e) {
                        report(`RTU ${serialPort}:${unitId} pack ${i + 1}: ${e.message}`);
                    }
                }

                if (packsOk > 0) {
                    send(mkStatus(date, qid, 1));
                    node.status({ fill: 'green', shape: 'dot', text: `RTU OK ${serialPort} id:${unitId}` });
                    opts.trackStat(qid, device.Name || '', true);
                    succeeded = true;
                } else if (attempt >= RETRY) {
                    report(`RTU ${serialPort}:${unitId} port deschis dar fara date`);
                    send(mkStatus(date, qid, 0));
                    node.status({ fill: 'yellow', shape: 'ring', text: `RTU fara date ${serialPort}` });
                    opts.trackStat(qid, device.Name || '', false);
                }
            } catch (e) {
                if (attempt >= RETRY) {
                    report(`RTU connect ${serialPort}: ${e.message}`);
                    send(mkStatus(date, qid, 0));
                    node.status({ fill: 'red', shape: 'ring', text: `RTU ERR ${serialPort}` });
                    opts.trackStat(qid, device.Name || '', false);
                }
            } finally {
                if (!connOk || !client.isOpen) await dropRTU(serialPort);
            }
            if (succeeded) break;
        }
        await delay(DELAY);
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Node registration
// ─────────────────────────────────────────────────────────────────────────────
function isInTimeWindow(from, to) {
    if (!from || !to) return true;
    const now = new Date();
    const cur = now.getHours() * 60 + now.getMinutes();
    const [fh, fm] = from.split(':').map(Number);
    const [th, tm] = to.split(':').map(Number);
    const f = fh * 60 + fm;
    const t = th * 60 + tm;
    if (f < t) return cur >= f && cur < t;
    return cur >= f || cur < t; // overnight span (ex: 22:00 – 06:00)
}

module.exports = function (RED) {

    // Lazy require — daca modbus-serial lipseste, nodul tot se inregistreaza
    let ModbusRTU;
    try {
        ModbusRTU = require('modbus-serial');
    } catch (e) {
        RED.log.warn('node-red-contrib-read-all-meters: modbus-serial nu a fost gasit (' + e.message + ')');
    }

    RED.httpAdmin.post('/read-all-meters-extended/:id/trigger',
        RED.auth.needsPermission('read-all-meters-extended.write'),
        function (req, res) {
            var node = RED.nodes.getNode(req.params.id);
            if (node != null) { node.receive({}); res.sendStatus(200); }
            else { res.sendStatus(404); }
        }
    );

    function ReadAllMetersNode(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        // Statistici comunicare — persista in memorie intre citiri, se reseteaza la redeploy
        const deviceStats = {};
        function trackStat(qid, name, success) {
            if (!deviceStats[qid]) {
                deviceStats[qid] = { QLeapId: qid, Name: name || '', totalReads: 0, successReads: 0, lastSuccess: null, lastError: null };
            }
            const s = deviceStats[qid];
            if (name) s.Name = name;
            s.totalReads++;
            if (success) { s.successReads++; s.lastSuccess = new Date().toISOString(); }
            else { s.lastError = new Date().toISOString(); }
        }

        // Optiuni configurabile cu valori default
        const opts = {
            dataSource:   config.dataSource   || 'csv',
            csvPath:      config.csvPath      || '',
            devicesJson:  config.devicesJson  || '[]',
            tcpPort: parseInt(config.tcpPort) || 502,
            tcpTimeout: parseInt(config.tcpTimeout) || 2000,
            tcpDelay: parseInt(config.tcpDelay) || 150,
            rtuTimeout: parseInt(config.rtuTimeout) || 500,
            rtuDelay:     parseInt(config.rtuDelay)    || 250,
            rtuBaudRate:  parseInt(config.rtuBaudRate) || 38400,
            throwOnError: config.throwOnError === true || config.throwOnError === 'true',
            retryCount:   Math.max(0, parseInt(config.retryCount) || 0),
            trackStat:    trackStat,
            logWarn:  (m) => { if (logFlags.warn)  node.warn(m); },
            logErr:   (m) => { if (logFlags.error) node.error(m); },
            keepOpen:     config.keepOpen === undefined ? true : (config.keepOpen === true || config.keepOpen === 'true'),
            owner:        node.id,
            isClosed:     () => closing
        };
        let closing = false;
        const logFlags = {
            warn:  config.logWarn  === undefined ? true : (config.logWarn  === true || config.logWarn  === 'true'),
            error: config.logError === undefined ? true : (config.logError === true || config.logError === 'true'),
            info:  config.logInfo  === true || config.logInfo === 'true'
        };

        // Output 3 — COM-urile tinute deschise de acest nod
        let lastPorts = new Set();
        function emitPorts(event, port) {
            if (closing) return;
            const ports = poolSnapshot(node.id);
            lastPorts = new Set(ports.map(x => poolKey(x.port)));
            node.send([null, null, {
                topic: 'COM/STATUS',
                payload: { event, port: port || null, timestamp: new Date().toISOString(), count: ports.length, ports }
            }]);
        }
        function onPoolChange(event, port) {
            // opened/dropped/closed: raporteaza doar porturile relevante pentru acest nod
            if (closing) return;
            const k = poolKey(port);
            const mine = event === 'opened' ? poolSnapshot(node.id).some(x => poolKey(x.port) === k) : lastPorts.has(k);
            if (!mine) return;   // port al altui nod
            if (logFlags.info) node.log(`COM ${port}: ${event}`);
            emitPorts(event, port);
        }
        poolEvents.on('change', onPoolChange);

        let timer = null;
        if ((config.schedType || 'none') === 'interval') {
            const schedInterval = Math.max(1, parseInt(config.schedInterval) || 10);
            const schedUnit = config.schedUnit || 'seconds';
            const schedFrom = (config.schedFrom || '').trim();
            const schedTo   = (config.schedTo   || '').trim();
            const unitMs = schedUnit === 'hours' ? 3600000 : schedUnit === 'minutes' ? 60000 : 1000;
            const unitLabel = { seconds: 's', minutes: 'm', hours: 'h' }[schedUnit] || 's';
            const timeLabel = schedFrom && schedTo
                ? `${schedInterval}${unitLabel} ${schedFrom}–${schedTo}`
                : `${schedInterval} ${schedUnit}`;
            node.status({ fill: 'blue', shape: 'ring', text: timeLabel });
            timer = setInterval(function () {
                if (isInTimeWindow(schedFrom, schedTo)) { node.receive({}); }
            }, schedInterval * unitMs);
        }

        node.on('close', async function (removed, done) {
            if (typeof removed === 'function') { done = removed; }
            closing = true;
            poolEvents.removeListener('change', onPoolChange);
            if (timer) { clearInterval(timer); timer = null; }
            try { await releaseOwner(node.id); } catch (_) { }
            if (done) done();
        });

        // ── Verificare initiala la activare: deschide COM-urile din lista si le tine deschise ──
        // (doar pentru sursa 'table' / 'csv'; pentru msg.payload porturile se deschid la prima citire)
        (async function prewarm() {
            if (!ModbusRTU || !opts.keepOpen) return;
            let list = null;
            try {
                if (opts.dataSource === 'table') list = JSON.parse(opts.devicesJson).filter(d => d.enabled !== false);
                else if (opts.dataSource === 'csv' && opts.csvPath) list = parseCSV(fs.readFileSync(opts.csvPath, 'utf8'));
            } catch (e) { opts.logWarn('Verificare initiala COM: ' + e.message); return; }
            if (!Array.isArray(list)) return;

            const ports = new Map(); // port -> baud (primul device de pe port)
            for (const d of list) {
                const r = rtuPortAndBaud(d, opts.rtuBaudRate);
                if (r && !ports.has(poolKey(r.port))) ports.set(poolKey(r.port), r);
            }
            for (const { port, baud } of ports.values()) {
                if (closing) return;
                try {
                    await withPortLock(port, () => closing ? null : acquireRTU(node.id, port, baud, ModbusRTU, 2000));
                } catch (e) {
                    opts.logWarn(`COM ${port} nu s-a putut deschide la activare: ${e.message} (se reincearca la prima citire)`);
                }
            }
        })();

        let busy = false;
        node.on('input', async function (msg, send, done) {
            send = send || node.send.bind(node);
            done = done || function (err) { if (err) node.error(err, msg); };

            // Un singur ciclu de citire la un moment dat — declansarile noi sunt ignorate pana se termina cel curent
            if (busy) {
                opts.logWarn('Citire anterioara inca in curs — declansare ignorata');
                return done();
            }
            busy = true;
            try {
                await runCycle(msg, send, done);
            } finally {
                // Fara "tine COM deschis": porturile se inchid la finalul fiecarui ciclu
                if (!opts.keepOpen) { try { await releaseOwner(node.id); } catch (_) { } }
                emitPorts('cycle');
                busy = false;
            }
        });

        async function runCycle(msg, send, done) {

            if (!ModbusRTU) {
                node.status({ fill: 'red', shape: 'ring', text: 'modbus-serial lipsa' });
                return done('modbus-serial not installed');
            }

            let devices;

            if (opts.dataSource === 'payload') {
                if (!Array.isArray(msg.payload) || msg.payload.length === 0) {
                    node.status({ fill: 'red', shape: 'ring', text: 'msg.payload invalid' });
                    return done('msg.payload trebuie sa fie un array de device-uri');
                }
                devices = msg.payload;
            } else if (opts.dataSource === 'table') {
                try {
                    const all = JSON.parse(opts.devicesJson);
                    devices = all.filter(d => d.enabled !== false);
                } catch (e) {
                    node.status({ fill: 'red', shape: 'ring', text: 'Lista device-uri corupta' });
                    return done('devicesJson invalid: ' + e.message);
                }
                if (!Array.isArray(devices) || devices.length === 0) {
                    node.status({ fill: 'red', shape: 'ring', text: 'Niciun device activ' });
                    return done('Niciun device activ in lista — bifeaza cel putin un device');
                }
            } else {
                // Sursa: fisier CSV
                const csvPath = opts.csvPath || msg.csvPath;
                if (!csvPath) {
                    node.status({ fill: 'red', shape: 'ring', text: 'CSV Path lipsa' });
                    return done('CSV Path not configured');
                }
                let content;
                try {
                    content = fs.readFileSync(csvPath, 'utf8');
                } catch (e) {
                    node.status({ fill: 'red', shape: 'ring', text: 'CSV read error' });
                    return done('Cannot read CSV file: ' + e.message);
                }
                devices = parseCSV(content);
            }

            devices.sort((a, b) => (Number(a.Order) || 0) - (Number(b.Order) || 0));

            const tcpDevices = devices.filter(d => !d.COM && d.IP && d.ModBusId);
            const rtuDevices = devices.filter(d => d.COM && d.ModBusId);

            // Grupeaza RTU by port serial — ordinea din Order se pastreaza per port (sortul global e stabil)
            const rtuByPort = {};
            for (const d of rtuDevices) {
                const port = (d.COM || '').trim().split(/\s+/)[0];
                if (!rtuByPort[port]) rtuByPort[port] = [];
                rtuByPort[port].push(d);
            }
            const portCount = Object.keys(rtuByPort).length;
            const statusText = `Citire ${devices.length} contoare${portCount > 1 ? ` (${portCount} COM parallel)` : ''}...`;
            node.status({ fill: 'blue', shape: 'dot', text: statusText });

            const readDate = new Date();
            try {
                await Promise.all([
                    readTCPDevices(node, send, tcpDevices, readDate, ModbusRTU, opts),
                    ...Object.values(rtuByPort).map(pg => withPortLock((pg[0].COM || '').trim().split(/\s+/)[0], () => readRTUDevices(node, send, pg, readDate, ModbusRTU, opts)))
                ]);
                node.status({ fill: 'green', shape: 'dot', text: `OK ${new Date().toLocaleTimeString()}` });
            } catch (e) {
                node.status({ fill: 'red', shape: 'ring', text: 'Eroare citire' });
                return done(e);
            }

            // Trimite statistici pe output 2 — cate un msg per device din ciclul curent
            for (const d of devices) {
                if (!d.QLeapId) continue;
                const s = deviceStats[d.QLeapId];
                if (!s) continue;
                const successRate = s.totalReads > 0 ? +(s.successReads / s.totalReads * 100).toFixed(1) : 0;
                send([null, {
                    payload: {
                        QLeapId: s.QLeapId,
                        Name: s.Name,
                        totalReads: s.totalReads,
                        successReads: s.successReads,
                        successRate: successRate,
                        lastSuccess: s.lastSuccess,
                        lastError: s.lastError
                    },
                    topic: 'STATS/' + s.QLeapId
                }]);
            }

            done();
        }
    }

    RED.nodes.registerType('read-all-meters-extended', ReadAllMetersNode);
};
