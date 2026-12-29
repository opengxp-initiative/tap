import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { z } from 'zod';
import { Refused } from './signatures.ts';

const widths = {
  BOOL: 1,
  U8: 1,
  I8: 1,
  I16: 2,
  U16: 2,
  F16: 2,
  BF16: 2,
  I32: 4,
  U32: 4,
  F32: 4,
  I64: 8,
  U64: 8,
  F64: 8,
};
const index = z.int().nonnegative();
const tensor = z.strictObject({
  dtype: z.enum(Object.keys(widths) as (keyof typeof widths)[]),
  shape: z.array(index).max(64),
  data_offsets: z.tuple([index, index]),
});
const limit = 16 * 1024 * 1024;

// JSON.parse keeps only the last occurrence of a key. Count member separators outside strings
// and compare with the validated index, including metadata and tensor descriptors.
function memberCount(raw: string) {
  let count = 0,
    quoted = false;
  for (let i = 0; i < raw.length; i++) {
    if (quoted && raw[i] === '\\') i++;
    else if (raw[i] === '"') quoted = !quoted;
    else if (!quoted && raw[i] === ':') count++;
  }
  return count;
}

// Parse only metadata. A renamed archive, a gap or trailing executable bytes must never pass intake.
export async function inspectTensors(path: string, format: string, bytes: number) {
  if (format !== 'safetensors') throw new Refused('TAP_E_UNVERIFIED_FORMAT');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Refused('TAP_E_FILE_TYPE');
    const prefix = Buffer.alloc(8);
    if ((await file.read(prefix)).bytesRead !== 8) throw Error();
    const length = Number(prefix.readBigUInt64LE());
    if (length < 2 || length > limit || length + 8 >= bytes) throw Error();
    const buffer = Buffer.alloc(length);
    let at = 0;
    while (at < length) {
      const read = await file.read(buffer, at, length - at, null);
      if (!read.bytesRead) throw Error();
      at += read.bytesRead;
    }
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
    if (!raw.startsWith('{')) throw Error();
    const header = JSON.parse(raw);
    const entries = [];
    let members = Object.keys(header).length;
    for (const [name, value] of Object.entries(header)) {
      if (name === '__metadata__') {
        members += Object.keys(z.record(z.string(), z.string()).parse(value)).length;
        continue;
      }
      if (!name) throw Error();
      const {
        dtype,
        shape,
        data_offsets: [start, end],
      } = tensor.parse(value);
      members += 3;
      const size = shape.reduce((n, d) => n * d, widths[dtype]);
      if (!Number.isSafeInteger(size) || end - start !== size) throw Error();
      entries.push({ start, end });
    }
    if (memberCount(raw) !== members) throw Error();
    let previous = 0;
    for (const { start, end } of entries.sort((a, b) => a.start - b.start || a.end - b.end)) {
      if (start !== previous) throw Error();
      previous = end;
    }
    if (!entries.length || previous + 8 + length !== bytes) throw Error();
  } catch {
    throw new Refused('TAP_E_TENSOR_LAYOUT');
  } finally {
    await file.close();
  }
}
