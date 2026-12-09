// Parser Cisco do módulo Estoque. TODAS as amostras abaixo são EXEMPLOS SINTÉTICOS escritos à mão
// para teste (seriais com prefixo TST/EXM, hostnames "exemplo-*"): NÃO são saídas reais de
// equipamentos da Seta nem de clientes.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CISCO_PARSER_VERSION,
  CiscoParserInputError,
  REDACTED_LINE,
  activeLicenseLevel,
  classifyInventoryEntry,
  isValidCiscoSerial,
  parseCiscoOutput,
  parseInventoryEntries,
  sanitizeAndParseCiscoOutput,
  sanitizeCiscoOutput,
} from '../src/modules/estoque/cisco-parser';

// EXEMPLO SINTÉTICO — show inventory de um 3850 com fonte, NM e SFP.
const SAMPLE_INVENTORY_3850 = `exemplo-sw01#show inventory
NAME: "c38xx Stack", DESCR: "c38xx Stack"
PID: WS-C3850-48U-S    , VID: V07  , SN: TST2101A0AA

NAME: "Switch 1", DESCR: "WS-C3850-48U-S"
PID: WS-C3850-48U-S    , VID: V07  , SN: TST2101A0AA

NAME: "Switch 1 - Power Supply A", DESCR: "Switch 1 - Power Supply A"
PID: PWR-C1-1100WAC    , VID: V02  , SN: EXM2050B1CD

NAME: "Switch 1 FRU Uplink Module 1", DESCR: "4x10G Uplink Module"
PID: C3850-NM-4-10G    , VID: V01  , SN: EXM2049C2EF

NAME: "Te1/1/1", DESCR: "SFP-10GBase-SR"
PID: SFP-10G-SR          , VID: V03  , SN: EXM2040D3GH
`;

// EXEMPLO SINTÉTICO — show version IOS-XE 16.x (imprime linha XE e linha IOS).
const SAMPLE_VERSION_XE = `Cisco IOS XE Software, Version 16.12.04
Cisco IOS Software [Gibraltar], Catalyst L3 Switch Software (CAT3K_CAA-UNIVERSALK9-M), Version 16.12.4, RELEASE SOFTWARE (fc5)
exemplo-sw01 uptime is 3 weeks, 2 days, 4 hours, 10 minutes
System image file is "flash:packages.conf"
License Level: ipservices
License Type: Permanent
Model Number                       : WS-C3850-48U
System Serial Number               : TST2101A0AA

Switch Ports Model              SW Version        SW Image              Mode
------ ----- -----              ----------        ----------            ----
*    1 56    WS-C3850-48U       16.12.4           CAT3K_CAA-UNIVERSALK9 INSTALL
     2 56    WS-C3850-48U       16.12.4           CAT3K_CAA-UNIVERSALK9 INSTALL
`;

// EXEMPLO SINTÉTICO — show version IOS clássico (2960X).
const SAMPLE_VERSION_IOS = `Cisco IOS Software, C2960X Software (C2960X-UNIVERSALK9-M), Version 15.2(7)E8, RELEASE SOFTWARE (fc3)
exemplo-sw02 uptime is 1 year, 10 weeks
System image file is "flash:c2960x-universalk9-mz.152-7.E8.bin"
Model number                    : WS-C2960X-48FPD-L
System serial number            : TST1950X9ZZ
`;

// EXEMPLO SINTÉTICO — show license (tradicional).
const SAMPLE_LICENSE_TRAD = `Index 1 Feature: ipservices
        Period left: Life time
        License Type: Permanent
        License State: Active, In Use
        License Priority: Medium
        License Count: Non-Counted
Index 2 Feature: ipbase
        Period left: Life time
        License Type: Permanent
        License State: Active, Not in Use
`;

// EXEMPLO SINTÉTICO — show license right-to-use (3850).
const SAMPLE_LICENSE_RTU = `Slot#  License name   Type     Count   Period left
----------------------------------------------------------
1      ipservices     permanent   N/A    Lifetime
--------------------------------------------------------

License Level In Use: ipservices
License Level on Reboot: ipservices
`;

// EXEMPLO SINTÉTICO — show license summary/status (Smart Licensing, 9300).
const SAMPLE_LICENSE_SMART = `Smart Licensing is ENABLED

Registration:
  Status: REGISTERED

License Authorization:
  Status: AUTHORIZED on Dec 01 2026 10:00:00 UTC

License Usage:
  License                 Entitlement tag               Count Status
  -----------------------------------------------------------------------------
  network-advantage       (C9300-48 Network Advantage)      1 IN USE
  dna-advantage           (C9300-48 DNA Advantage)          1 IN USE
`;

describe('parser Cisco — show inventory (amostras sintéticas)', () => {
  it('extrai PID, VID e serial do chassi e cada componente', () => {
    const entries = parseInventoryEntries(SAMPLE_INVENTORY_3850);
    assert.equal(entries.length, 5);
    assert.deepEqual(
      entries.map((e) => e.pid),
      ['WS-C3850-48U-S', 'WS-C3850-48U-S', 'PWR-C1-1100WAC', 'C3850-NM-4-10G', 'SFP-10G-SR']
    );
    const r = parseCiscoOutput('SHOW_INVENTORY', SAMPLE_INVENTORY_3850);
    assert.equal(r.status, 'OK', JSON.stringify(r.warnings));
    assert.equal(r.parserVersion, CISCO_PARSER_VERSION);
    const get = (t: string) => r.facts.filter((f) => f.factType === t);
    assert.equal(get('PID')[0].value, 'WS-C3850-48U-S');
    assert.equal(get('SERIAL')[0].value, 'TST2101A0AA');
    assert.equal(get('SERIAL')[0].confidence, 'ALTA');
    assert.equal(get('PSU')[0].value, 'PWR-C1-1100WAC');
    assert.equal(get('MODULE')[0].value, 'C3850-NM-4-10G');
    assert.equal(get('TRANSCEIVER')[0].value, 'SFP-10G-SR');
    assert.match(get('SERIAL')[0].rawLine, /^PID: WS-C3850-48U-S/);
  });

  it('classifica componentes por PID/descrição', () => {
    assert.equal(classifyInventoryEntry({ name: 'Switch 1', descr: 'WS-C3850-48U-S', pid: 'WS-C3850-48U-S' }), 'CHASSIS');
    assert.equal(classifyInventoryEntry({ name: 'PS A', descr: 'x', pid: 'PWR-C1-715WAC' }), 'PSU');
    assert.equal(classifyInventoryEntry({ name: 'x', descr: 'x', pid: 'STACK-T1-50CM' }), 'STACK_CABLE');
    assert.equal(classifyInventoryEntry({ name: 'Gi1/1/1', descr: '1000BaseLX SFP', pid: 'GLC-LH-SMD' }), 'TRANSCEIVER');
    assert.equal(classifyInventoryEntry({ name: 'Uplink', descr: 'x', pid: 'C3850-NM-4-1G' }), 'MODULE');
  });

  it('serial fora do padrão vira SUSPEITO e o resultado fica PARCIAL', () => {
    const txt = `NAME: "Switch 1", DESCR: "WS-C3850-24P-L"\nPID: WS-C3850-24P-L , VID: V01 , SN: 12345\n`;
    const r = parseCiscoOutput('SHOW_INVENTORY', txt);
    assert.equal(r.status, 'PARCIAL');
    assert.equal(r.facts.find((f) => f.factType === 'SERIAL')!.confidence, 'SUSPEITO');
  });

  it('SN vazio não "puxa" a linha seguinte como serial', () => {
    const txt = 'NAME: "Switch 1", DESCR: "x"\nPID: WS-C3850-48U-S , VID: V07 , SN: TST2101A0AA\n\nNAME: "Fan 1", DESCR: "Fan"\nPID: FAN-T1 , VID: , SN:\n\nNAME: "Te1/1/1", DESCR: "SFP-10GBase-SR"\nPID: SFP-10G-SR , VID: V03 , SN: EXM2040D3GH\n';
    const e = parseInventoryEntries(txt);
    assert.equal(e.length, 3);
    assert.equal(e[1].serial, '');
    assert.equal(e[2].serial, 'EXM2040D3GH');
  });

  it('texto que não é show inventory: PARSE_FALHOU, sem palpite', () => {
    const r = parseCiscoOutput('SHOW_INVENTORY', 'qualquer coisa\nsem padrão');
    assert.equal(r.status, 'PARSE_FALHOU');
    assert.equal(r.facts.length, 0);
  });

  it('valida serial Cisco', () => {
    assert.ok(isValidCiscoSerial('TST2101A0AA'));
    assert.ok(!isValidCiscoSerial('tst2101a0aa'));
    assert.ok(!isValidCiscoSerial('ABC123'));
  });
});

describe('parser Cisco — show version (amostras sintéticas)', () => {
  it('IOS-XE: versão da linha XE, imagem, modelo, serial, licença e stack', () => {
    const r = parseCiscoOutput('SHOW_VERSION', SAMPLE_VERSION_XE);
    const v = (t: string) => r.facts.find((f) => f.factType === t);
    assert.equal(v('OS_VERSION')!.value, '16.12.04');
    assert.equal(v('OS_FAMILY')!.value, 'IOS-XE');
    assert.equal(v('IMAGE')!.value, 'flash:packages.conf');
    assert.equal(v('MODEL')!.value, 'WS-C3850-48U');
    assert.equal(v('SERIAL')!.value, 'TST2101A0AA');
    assert.equal(v('LICENSE_LEVEL')!.value, 'ipservices');
    assert.match(v('UPTIME')!.value, /^3 weeks/);
    const members = r.facts.filter((f) => f.factType === 'STACK_MEMBER');
    assert.equal(members.length, 2);
    assert.equal(members[0].meta!.active, 'true');
    assert.equal(members[1].meta!.swVersion, '16.12.4');
    assert.equal(r.status, 'OK', JSON.stringify(r.warnings));
  });

  it('IOS clássico: versão 15.2(7)E8 e serial minúsculo no rótulo', () => {
    const r = parseCiscoOutput('SHOW_VERSION', SAMPLE_VERSION_IOS);
    assert.equal(r.facts.find((f) => f.factType === 'OS_VERSION')!.value, '15.2(7)E8');
    assert.equal(r.facts.find((f) => f.factType === 'OS_FAMILY')!.value, 'IOS');
    assert.equal(r.facts.find((f) => f.factType === 'SERIAL')!.value, 'TST1950X9ZZ');
    assert.equal(r.facts.find((f) => f.factType === 'MODEL')!.value, 'WS-C2960X-48FPD-L');
  });

  it('ASA e NX-OS (linhas sintéticas)', () => {
    const asa = parseCiscoOutput('SHOW_VERSION', 'Cisco Adaptive Security Appliance Software Version 9.16(4)\n');
    assert.equal(asa.facts.find((f) => f.factType === 'OS_VERSION')!.value, '9.16(4)');
    const nx = parseCiscoOutput('SHOW_VERSION', 'Software\n  NXOS: version 9.3(10)\n');
    assert.equal(nx.facts.find((f) => f.factType === 'OS_FAMILY')!.value, 'NX-OS');
    assert.equal(nx.facts.find((f) => f.factType === 'OS_VERSION')!.value, '9.3(10)');
  });

  it('sem versão reconhecida: aviso e nada inventado', () => {
    const r = parseCiscoOutput('SHOW_VERSION', 'exemplo-sw uptime is 2 days\n');
    assert.ok(!r.facts.some((f) => f.factType === 'OS_VERSION'));
    assert.ok(r.warnings.some((w) => /não reconhecida/.test(w)));
    assert.equal(r.status, 'PARCIAL');
  });
});

describe('parser Cisco — show license (amostras sintéticas)', () => {
  it('tradicional: features com tipo e estado; nível em uso = ipservices', () => {
    const r = parseCiscoOutput('SHOW_LICENSE', SAMPLE_LICENSE_TRAD);
    const lic = r.facts.filter((f) => f.factType === 'LICENSE');
    assert.deepEqual(lic.map((f) => f.value), ['ipservices', 'ipbase']);
    assert.equal(lic[0].meta!.licenseType, 'Permanent');
    assert.equal(lic[0].meta!.licenseState, 'Active, In Use');
    assert.equal(activeLicenseLevel(r.facts), 'ipservices');
  });

  it('right-to-use do 3850', () => {
    const r = parseCiscoOutput('SHOW_LICENSE', SAMPLE_LICENSE_RTU);
    const row = r.facts.find((f) => f.factType === 'LICENSE')!;
    assert.equal(row.value, 'ipservices');
    assert.equal(row.meta!.licenseType, 'permanent');
    assert.equal(activeLicenseLevel(r.facts), 'ipservices');
  });

  it('Smart Licensing: registro, autorização e licenças em uso', () => {
    const r = parseCiscoOutput('SHOW_LICENSE', SAMPLE_LICENSE_SMART);
    assert.equal(r.facts.find((f) => f.factType === 'SMART_REGISTRATION')!.value, 'REGISTERED');
    assert.equal(r.facts.find((f) => f.factType === 'SMART_AUTHORIZATION')!.value, 'AUTHORIZED');
    const lic = r.facts.filter((f) => f.factType === 'LICENSE').map((f) => f.value);
    assert.deepEqual(lic, ['network-advantage', 'dna-advantage']);
    assert.equal(activeLicenseLevel(r.facts), 'network-advantage');
  });
});

describe('parser Cisco — higienização e recusas', () => {
  it('recusa running-config (pode ter senha)', () => {
    assert.throws(
      () => sanitizeCiscoOutput('Building configuration...\n\nCurrent configuration : 1234 bytes\nhostname exemplo\n'),
      (e: unknown) => e instanceof CiscoParserInputError && e.code === 'RUNNING_CONFIG_REJECTED'
    );
  });

  it('remove linhas com password/secret/community/key e guarda o hash do original', () => {
    const raw = `${SAMPLE_VERSION_IOS}enable secret 5 $1$EXEMPLO$falso\nsnmp-server community exemplo-falso RO\nusername admin password 0 exemplo-falso\n`;
    const s = sanitizeCiscoOutput(raw);
    assert.equal(s.redactedLines, 3);
    assert.ok(!/exemplo-falso|\$1\$/.test(s.text));
    assert.ok(s.text.includes(REDACTED_LINE));
    assert.match(s.sha256, /^[a-f0-9]{64}$/);
  });

  it('recusa vazio, binário e acima do limite', () => {
    assert.throws(() => sanitizeCiscoOutput('   '), (e: unknown) => e instanceof CiscoParserInputError && e.code === 'EMPTY');
    assert.throws(() => sanitizeCiscoOutput('a\u0000b'), (e: unknown) => e instanceof CiscoParserInputError && e.code === 'BINARY');
    assert.throws(() => sanitizeCiscoOutput('x'.repeat(256 * 1024 + 1)), (e: unknown) => e instanceof CiscoParserInputError && e.code === 'TOO_LARGE');
  });

  it('tipo de comando fora dos 3 aceitos é recusado', () => {
    assert.throws(
      () => sanitizeAndParseCiscoOutput('SHOW_RUN' as never, 'x'),
      (e: unknown) => e instanceof CiscoParserInputError && e.code === 'INVALID_KIND'
    );
  });
});
