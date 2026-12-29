// Synthetic authority adapted from Ink scripts/corpus/make-tsa.sh at f6522c0a980b8b0f88ff930a565c9781bf9eeca9 (Apache-2.0).
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestOf } from '@opengxp/kit';
import { rfc3161 } from '@opengxp/ink-format/rfc3161';

// Generate fresh signing material in each private test directory, with no network or retained trust.
export function localTsa(dir: string) {
  function run(...args: string[]) {
    return execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 });
  }
  writeFileSync(
    join(dir, 'openssl.cnf'),
    `[req]
distinguished_name = dn
prompt = no
[dn]
CN = Tap synthetic TSA
[ca_ext]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
[tsa_ext]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,timeStamping
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
[tsa]
default_tsa = authority
[authority]
serial = ./serial
crypto_device = builtin
signer_digest = sha256
default_policy = 1.3.6.1.4.1.99999.7
digests = sha256
accuracy = secs:1
ordering = no
tsa_name = no
ess_cert_id_chain = no
ess_cert_id_alg = sha256
`,
  );
  writeFileSync(join(dir, 'serial'), '01\n');
  for (const name of ['root', 'tsa'])
    run('genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256', '-out', name + '.key');
  run(
    'req',
    '-new',
    '-x509',
    '-config',
    'openssl.cnf',
    '-key',
    'root.key',
    '-subj',
    '/CN=Tap synthetic test root',
    '-days',
    '1',
    '-set_serial',
    '1',
    '-extensions',
    'ca_ext',
    '-out',
    'root.pem',
  );
  run('req', '-new', '-config', 'openssl.cnf', '-key', 'tsa.key', '-out', 'tsa.csr');
  run(
    'x509',
    '-req',
    '-in',
    'tsa.csr',
    '-CA',
    'root.pem',
    '-CAkey',
    'root.key',
    '-set_serial',
    '2',
    '-days',
    '1',
    '-extfile',
    'openssl.cnf',
    '-extensions',
    'tsa_ext',
    '-out',
    'tsa.pem',
  );
  const rootPem = readFileSync(join(dir, 'root.pem'), 'utf8');
  return rfc3161(
    { endpoint: 'https://test.invalid/', rootPem, expectedRoot: digestOf(new X509Certificate(rootPem).raw) },
    async (_, request) => {
      writeFileSync(join(dir, 'query'), request!.body as Buffer);
      const reply = run(
        'ts',
        '-reply',
        '-config',
        'openssl.cnf',
        '-queryfile',
        'query',
        '-signer',
        'tsa.pem',
        '-inkey',
        'tsa.key',
        '-chain',
        'root.pem',
      );
      return new Response(new Uint8Array(reply), { headers: { 'content-type': 'application/timestamp-reply' } });
    },
  );
}
