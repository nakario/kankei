const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { fixture } = require('./helpers.cjs')
const cli = path.resolve('dist/cli.cjs')
const api = require('../dist/core.cjs')

// Minimal SCIP protobuf encoder for test fixtures.
function encodeVarint(n) {
  let v = BigInt.asUintN(64, BigInt(n))
  const out = []
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n))
    v >>= 7n
  }
  out.push(Number(v))
  return Buffer.from(out)
}
const tag = (field, wire) => encodeVarint((field << 3) | wire)
const bytesField = (field, buf) => Buffer.concat([tag(field, 2), encodeVarint(buf.length), buf])
const strField = (field, s) => bytesField(field, Buffer.from(s, 'utf8'))
const varintField = (field, n) => Buffer.concat([tag(field, 0), encodeVarint(n)])

function encodeOccurrence({ range, symbol, symbolRoles = 0, unpacked = false }) {
  const parts = []
  if (range?.length) {
    if (unpacked) {
      for (const n of range) parts.push(varintField(1, n))
    } else {
      parts.push(bytesField(1, Buffer.concat(range.map(encodeVarint))))
    }
  }
  if (symbol) parts.push(strField(2, symbol))
  if (symbolRoles) parts.push(varintField(3, symbolRoles))
  return Buffer.concat(parts)
}

function encodeDocument({ relativePath, language = 'typescript', positionEncoding = 0, occurrences = [] }) {
  const parts = [strField(1, relativePath)]
  for (const occ of occurrences) parts.push(bytesField(2, encodeOccurrence(occ)))
  if (language) parts.push(strField(4, language))
  if (positionEncoding) parts.push(varintField(6, positionEncoding))
  return Buffer.concat(parts)
}

function encodeIndex({ toolName = 'scip-typescript', toolVersion = '0.3.0', projectRoot = 'file:///repo', documents = [] }) {
  const toolInfo = Buffer.concat([strField(1, toolName), strField(2, toolVersion)])
  const metadata = Buffer.concat([varintField(1, 0), bytesField(2, toolInfo), strField(3, projectRoot)])
  const parts = [bytesField(1, metadata)]
  for (const doc of documents) parts.push(bytesField(2, encodeDocument(doc)))
  return Buffer.concat(parts)
}

test('parseScipIndex decodes metadata, packed/unpacked ranges, and position encodings', () => {
  const buf = encodeIndex({
    toolName: 'scip-go',
    toolVersion: '0.1.0',
    documents: [
      {
        relativePath: 'src/a.ts',
        language: 'typescript',
        positionEncoding: 2,
        occurrences: [
          { range: [1, 4, 10], symbol: 'scip-go gomod pkg 1.0 Fn().', symbolRoles: 1 },
          { range: [2, 0, 2, 6], symbol: 'scip-go gomod pkg 1.0 Fn().', symbolRoles: 8, unpacked: true },
        ],
      },
    ],
  })
  const parsed = api.parseScipIndex(buf)
  assert.equal(parsed.metadata.toolName, 'scip-go')
  assert.equal(parsed.metadata.toolVersion, '0.1.0')
  assert.equal(parsed.documents.length, 1)
  assert.equal(parsed.documents[0].relativePath, 'src/a.ts')
  assert.equal(parsed.documents[0].positionEncoding, 2)
  assert.deepEqual(parsed.documents[0].occurrences[0].range, [1, 4, 10])
  assert.deepEqual(parsed.documents[0].occurrences[1].range, [2, 0, 2, 6])

  assert.throws(() => api.parseScipIndex(Buffer.from([0x12, 0x05, 0x01])), { code: 'badScip' })
})

test('captureScip imports cross-file references with owner capture, filters, shards, and drift review', async (t) => {
  const f = fixture(t, {
    'src/math.ts': 'export function total(a: number) {\n  return a * 2\n}\nexport function helper() { return total(1) }\n',
    'src/cart.ts': 'import { total } from "./math"\nexport function checkout(c: any) {\n  return c.total(10)\n}\n',
    'src/extra.ts': 'export function other(c: any) {\n  return c.total(20)\n}\n',
  })
  await api.indexWorkspace(f.ws)

  const symTotal = 'scip-typescript npm demo 1.0.0 src/`math.ts`/total().'
  const symLocal = 'local 0'
  const symExternal = 'scip-typescript npm external 1.0.0 lib/`ext.ts`/ext().'
  const symAmbig = 'scip-typescript npm demo 1.0.0 src/`ambig.ts`/dup().'

  const scipPath = path.join(f.root, 'index.scip')
  fs.writeFileSync(
    scipPath,
    encodeIndex({
      documents: [
        {
          relativePath: 'src/math.ts',
          positionEncoding: 1, // UTF-8
          occurrences: [
            { range: [0, 16, 21], symbol: symTotal, symbolRoles: 1 }, // def: total
            { range: [3, 34, 39], symbol: symTotal, symbolRoles: 0 }, // same-file ref: total
            { range: [0, 22, 23], symbol: symLocal, symbolRoles: 1 },
            { range: [1, 9, 10], symbol: symLocal, symbolRoles: 0 },
            { range: [3, 16, 22], symbol: symAmbig, symbolRoles: 1 },
          ],
        },
        {
          relativePath: 'src/cart.ts',
          positionEncoding: 1,
          occurrences: [
            { range: [2, 11, 16], symbol: symTotal, symbolRoles: 0 }, // cross-file ref: total
            { range: [1, 16, 24], symbol: symExternal, symbolRoles: 0 }, // external symbol
            { range: [1, 16, 24], symbol: symAmbig, symbolRoles: 1 }, // 2nd def -> ambiguous
          ],
        },
        {
          relativePath: 'src/extra.ts',
          positionEncoding: 1,
          occurrences: [
            { range: [1, 11, 16], symbol: symTotal, symbolRoles: 0 }, // 2nd cross-file ref
            { range: [0, 16, 21], symbol: symAmbig, symbolRoles: 0 }, // ref to ambiguous sym
          ],
        },
        {
          relativePath: 'not-indexed.ts',
          occurrences: [{ range: [0, 0, 3], symbol: symTotal, symbolRoles: 0 }],
        },
        {
          relativePath: '../outside.ts',
          occurrences: [{ range: [0, 0, 3], symbol: symTotal, symbolRoles: 0 }],
        },
      ],
    }),
  )

  // maxLinks limit rejects oversized capture before mutating graph.
  await assert.rejects(() => api.captureScip(f.ws, scipPath, { maxLinks: 1 }), { code: 'tooLarge' })
  assert.equal(f.ws.load().links.filter((l) => l.owner === 'capture').length, 0)

  // CLI capture with --file and --shard filters to src/cart.ts and writes shard.
  const res = spawnSync(
    process.execPath,
    [cli, 'capture', '--scip', scipPath, '--file', 'src/cart.ts', '--shard', 'scip', '--json', '--root', f.root],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  const payload = JSON.parse(res.stdout)
  assert.equal(payload.captured, 1)
  assert.equal(payload.stats.skippedDocuments, 2)
  assert.equal(payload.stats.skippedAmbiguousSymbols, 1)

  const capturedLink = payload.links[0]
  assert.equal(capturedLink.owner, 'capture')
  assert.equal(capturedLink.rel, 'references')
  assert.equal(capturedLink.evidence, 'scip:' + symTotal)

  const shardPath = path.join(f.root, '.kankei', 'links', 'scip.json')
  assert(fs.existsSync(shardPath), 'expected .kankei/links/scip.json shard to be written')
  const shardGraph = JSON.parse(fs.readFileSync(shardPath, 'utf8'))
  assert.equal(shardGraph.links.length, 1)
  assert.equal(shardGraph.links[0].owner, 'capture')

  // Default capture (without --include-same-file) adds src/extra.ts -> src/math.ts (2 cross-file total).
  const resAll = await api.captureScip(f.ws, scipPath, { symbol: 'total()' })
  assert.equal(resAll.captured, 2)

  // With includeSameFile: true, also captures same-file ref in src/math.ts (3 total).
  const resSame = await api.captureScip(f.ws, scipPath, { includeSameFile: true })
  assert.equal(resSame.captured, 3)

  // Editing an endpoint file transitions captured links to review.
  fs.appendFileSync(path.join(f.root, 'src/cart.ts'), '// touched\n')
  const afterEdit = await api.indexWorkspace(f.ws)
  assert.equal(api.findLink(afterEdit, capturedLink.id).status, 'review')
})

test('captureScip converts UTF-8, UTF-16, and UTF-32 positions accurately across multibyte and CRLF text', async (t) => {
  // Line 0: "// 😀日本\r\n"
  // Line 1: "const 😀値 = fn()\r\n"
  // Line 2: "export function fn() { return 1 }\r\n"
  const f = fixture(t, {
    'src/def.ts': '// 😀日本\r\nexport function fn() { return 1 }\r\n',
    'src/use_utf8.ts': '// 😀日本\r\nconst 😀値 = fn()\r\n',
    'src/use_utf16.ts': '// 😀日本\r\nconst 😀値 = fn()\r\n',
    'src/use_utf32.ts': '// 😀日本\r\nconst 😀値 = fn()\r\n',
  })
  await api.indexWorkspace(f.ws)

  // On line 1 "const 😀値 = fn()":
  // "const " = 6 ASCII
  // "😀"     = 4 UTF-8 bytes, 2 UTF-16 code units, 1 UTF-32 code point
  // "値"     = 3 UTF-8 bytes, 1 UTF-16 code unit,  1 UTF-32 code point
  // " = "    = 3 ASCII
  // -> "fn" starts at:
  //   UTF-8:  6 + 4 + 3 + 3 = 16 .. 18
  //   UTF-16: 6 + 2 + 1 + 3 = 12 .. 14
  //   UTF-32: 6 + 1 + 1 + 3 = 11 .. 13
  const symFn = 'scip-typescript npm demo 1.0.0 src/`def.ts`/fn().'
  const scipPath = path.join(f.root, 'encodings.scip')
  fs.writeFileSync(
    scipPath,
    encodeIndex({
      documents: [
        {
          relativePath: 'src/def.ts',
          positionEncoding: 1,
          occurrences: [{ range: [1, 16, 18], symbol: symFn, symbolRoles: 1 }],
        },
        {
          relativePath: 'src/use_utf8.ts',
          positionEncoding: 1,
          occurrences: [{ range: [1, 16, 18], symbol: symFn, symbolRoles: 0 }],
        },
        {
          relativePath: 'src/use_utf16.ts',
          positionEncoding: 2,
          occurrences: [{ range: [1, 12, 14], symbol: symFn, symbolRoles: 0 }],
        },
        {
          relativePath: 'src/use_utf32.ts',
          positionEncoding: 3,
          occurrences: [{ range: [1, 11, 1, 13], symbol: symFn, symbolRoles: 0 }],
        },
      ],
    }),
  )

  const res = await api.captureScip(f.ws, scipPath)
  assert.equal(res.captured, 3)
  const g = f.ws.load()
  for (const l of res.links) {
    assert.equal(api.findAnchor(g, l.source).binding.exact, 'fn')
    assert.equal(api.findAnchor(g, l.target).binding.exact, 'fn')
  }
})
