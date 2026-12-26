// Opt-in check using new projects only. No file path or existing project input.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { credentials } from '../adapters/identity.mjs'
import { createBook, openBook, forkBook } from '../adapters/project-book.mjs'
import { connectStudio } from './studio-host.mjs'
const [pair, cli] = process.argv.slice(2)
await connectStudio(
  pair,
  async (hostVersion) => {
    const opts = await credentials(pair, 'region', false, false, false, false, true)
    assert.equal(opts.hostVersion, hostVersion)
    console.log('Photoshop', hostVersion)
    const projectId = await createBook(opts, { width: 1600, height: 1000, dpi: 144, transparent: true })
    const book = await openBook(opts, projectId)
    console.log('New local check', projectId)
    async function check(task) {
      const c = new Client({ name: 'atelier-studio-check', version: '1.0.0' })
      const t = new StdioClientTransport({
        command: process.execPath,
        args: [
          'apps/mcp/main.mjs',
          '--backend',
          'project',
          '--run',
          projectId,
          '--pair',
          pair,
          '--pixels',
          'region',
        ],
      })
      const call = async (name, args = {}, code) => {
        const r = await c.callTool({ name, arguments: args }, undefined, { timeout: 135000 })
        const o = r.structuredContent
        assert.equal(
          code ? o.code : o.status,
          code ?? 'ok',
          name + ' ' + (o.code ?? '') + ' ' + (o.requestId ?? '')
        )
        return o
      }
      try {
        await c.connect(t)
        let caps
        for (let i = 0; i < 60; i++) {
          caps = await call('ps_capabilities')
          if (caps.available) break
          await delay(250)
        }
        assert.ok(caps.writeEnabled)
        assert.equal(caps.hostVersion, hostVersion)
        const bind = { projectId, sessionId: caps.sessionId, revision: caps.revision }
        async function apply(edit) {
          const requestId = randomUUID()
          const p = await call('ps_plan', { ...bind, edit, requestId })
          if (p.planes.length)
            await call('ps_preview', {
              ...bind,
              planId: p.planId,
              plane: 0,
              box: { left: 710, top: 420, right: 900, bottom: 605 },
            })
          const r = await call('ps_apply', { ...bind, requestId, planId: p.planId })
          assert.equal(r.outcome, 'committed')
          assert.ok(r.proof.reopened && (!edit.undo || r.proof.undo))
          await call('ps_inspect', bind, 'STALE_REVISION')
          bind.revision = r.revision
          assert.equal((await call('ps_checkpoint', { ...bind, step: r.step })).source, r.source)
          console.log('Verified', r.step, edit.kind, edit.effect ?? '')
          return requestId
        }
        return await task({ call, apply, bind })
      } finally {
        await c.close()
      }
    }
    const box = { left: 125, top: 102, right: 1350, bottom: 865 }
    const wash = {
      type: 'wash',
      axis: 'x',
      box,
      stops: [
        [0, 26, 24, 61, 255],
        [1, 221, 156, 183, 255],
      ],
    }
    const widths = [
      [0, 1],
      [0.47, 38],
      [1, 3],
    ]
    const ink = {
      id: 'arc',
      renderer: 'ink-v1',
      seed: 35,
      hardness: 0.6,
      aspect: 0.8,
      spacing: 1.25,
      opacity: 0.9,
      flow: [
        [0, 0.3],
        [1, 0.65],
      ],
      grain: 0.2,
      colors: [
        [0, 220, 207, 255],
        [1, 255, 190, 167],
      ],
    }
    const arc = {
      type: 'ink',
      ink,
      widths,
      knots: [
        [
          [80, 730],
          [80, 730],
          [430, 20],
        ],
        [
          [860, 880],
          [1490, 240],
          [1490, 240],
        ],
      ],
    }
    const requestId = await check(async ({ apply }) => {
      await apply({
        kind: 'paint',
        group: 'Study',
        layers: [
          {
            name: 'Line',
            steps: [
              wash,
              arc,
              { ...wash, mode: 'erase', box: { left: 760, top: 450, right: 810, bottom: 540 } },
            ],
          },
        ],
      })
      return apply({
        kind: 'brush',
        stroke: 'arc',
        brush: {
          widths,
          ink: { ...ink, hardness: 0.17 },
          tip: {
            texture: [
              [120, 250],
              [226, 92],
            ],
            wet: 0.3,
          },
        },
        undo: true,
      })
    })
    await check(async ({ call, apply, bind }) => {
      assert.equal((await call('ps_job', { requestId })).outcome, 'committed')
      const inspect = () => call('ps_inspect', bind)
      const id = (await inspect()).layers.find((l) => l.name === 'Line').id
      await apply({ kind: 'meta', id, duplicate: 'Blur source' })
      await apply({ kind: 'mask', id, mask: [{ box, shape: 'ellipse', feather: 40 }], undo: false })
      await apply({ kind: 'mask', id, mask: [{ box, feather: 60 }] })
      const duplicate = (await inspect()).layers.find((l) => l.name === 'Blur source').id
      await apply({ kind: 'native', id: duplicate, effect: 'smart' })
      const smart = (await inspect()).layers.find((l) => l.kind === 'smart').id
      await apply({ kind: 'native', effect: 'blur', id: smart, radius: 3.5 })
      await apply({
        kind: 'native',
        effect: 'gradient',
        name: 'Gradient',
        angle: 36,
        colors: [
          [117, 15, 246],
          [254, 216, 125],
        ],
      })
      await apply({ kind: 'native', effect: 'shape', name: 'Rectangle', box, colors: [[166, 67, 105]] })
      assert.ok((await call('ps_export', { ...bind, exportId: randomUUID() })).verified)
    })
    const at = await book.readStep(2)
    const branch = await openBook(opts, await forkBook(opts, book, 2, at.source))
    assert.deepEqual((await branch.current()).bindings, at.bindings)
    opts.secret.fill(0)
    console.log('Verified project, rebind, export and fork')
  },
  cli
)
