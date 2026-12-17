// One phase per fresh Codex app-server. Force a fully new tool process
// between the ambiguous commit and opening the next version.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { PNG } from 'pngjs'
export async function checkRetouch({ caps, call, home, results }) {
  async function connect(previous) {
    for (let i = 0; i < 36; i++) {
      caps = await call('ps_capabilities')
      if (caps.available && caps.sessionId !== previous)
        return { projectId: caps.projectId, sessionId: caps.sessionId }
      await wait(400)
    }
    throw Error('Retouch panel offline')
  }
  let binding = await connect()
  const inspect = async () => {
    const state = await call('ps_inspect', binding)
    assert.equal(state.frozen, false, 'Unverified saved version. Inspect the reserved job.')
    return state
  }
  const reconcile = async (state, first = 1) => {
    for (let i = first; i < state.versions.length; i++) {
      const { requestId, action, revision: after, undo } = state.versions[i]
      const job = { ...binding, requestId, action }
      assert.equal((await call('ps_job', job)).revision, after)
      const before = state.versions[i - 1].revision
      const report = await call('ps_verify', { ...binding, action, before, after })
      assert.equal(report.verdict, 'PASS')
      assert.equal(report.outside, 0)
      assert.equal(undo, i === 2)
      console.log(action, report.composite, report.protectedLayers, report.targets)
      results.push({ requestId, action, before, after, undo, report })
      await call('ps_job', { ...job, action: i === 1 ? 'bend-tip' : 'warm-lights' }, 'REQUEST_CONFLICT')
      await call('ps_apply', { ...job, planId: randomUUID() }, 'REQUEST_CONFLICT')
    }
  }
  const state = await inspect()
  await reconcile(state)
  if (!state.next) {
    assert.equal(caps.writeEnabled, false)
    return
  }
  const stage = state.versions.length
  const targets = stage === 1 ? state.targets.slice(0, 2) : state.targets.slice(2)
  const images = async (revision, phase) => {
    for (const t of targets)
      for (const plane of ['composite', 'layer']) {
        const sample = await call('ps_preview', {
          ...binding,
          revision,
          bounds: t.region,
          ...(plane === 'layer' ? { layer: t.id } : {}),
        })
        assert.equal(sample.rgba.width, t.region.right - t.region.left)
        assert.equal(sample.rgba.height, t.region.bottom - t.region.top)
        await writeFile(join(home, phase + '-' + t.id + '-' + plane + '.png'), PNG.sync.write(sample.rgba), {
          flag: 'wx',
        })
      }
  }
  await images(state.revision, 'before')
  const requestId = randomUUID()
  const job = { requestId, action: state.next }
  const input = { ...binding, ...job, expectedRevision: state.revision }
  await call('ps_plan', { ...input, path: 'other.psd' }, 'INVALID_ARGUMENT')
  const plan = await call('ps_plan', input)
  assert.deepEqual(
    plan.targets.map((t) => t.id),
    targets.map((t) => t.id)
  )
  console.log('Apply', state.next, requestId)
  const args = { ...binding, ...job, planId: plan.planId }
  await call('ps_apply', { ...args, requestId: randomUUID() }, 'PLAN_EXPIRED')
  if (stage === 1 && caps.disconnectTest) {
    await call('ps_apply', args, 'UNKNOWN')
    binding = await connect(binding.sessionId)
    await call('ps_inspect', { projectId: input.projectId, sessionId: input.sessionId }, 'STALE_BINDING')
    console.log('Lost reply, new session, previous binding rejected')
  } else await call('ps_apply', args)
  const after = await inspect()
  assert.equal(after.versions.length, stage + 1)
  assert.equal(after.versions.at(-1).requestId, requestId)
  if (stage === 2) assert.notEqual(after.versions[1].document, after.versions[2].document)
  await reconcile(after, stage)
  await images(after.revision, 'after')
  results.push({ stage, sessionChanged: input.sessionId !== binding.sessionId })
}
