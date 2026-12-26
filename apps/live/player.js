// Local, offline study. Read only the numbered planes in the plugin bundle.
// A panel reload never resumes an old document or starts a new one.
const { app, core, constants: C } = require('photoshop')
const { entrypoints, storage, host } = require('uxp')
const ui = (id) => document.getElementById(id)
const play = ui('play'),
  stopButton = ui('stop'),
  step = ui('step')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const check = (ok) => {
  if (!ok) throw Error('文档或图层已变动')
}
let running = false,
  stopRequested = false,
  paused = false
ui('title').textContent = study.title
function progress(i) {
  ui('count').textContent =
    String(i).padStart(2, '0') +
    '  /  ' +
    study.layers.length +
    '     ·     ' +
    study.width +
    ' × ' +
    study.height
  ui('bar').style.width = (100 * i) / study.layers.length + '%'
}
progress(0)
const views = study.scene
  ? sceneViews(study.scene, study.groups, study.width, study.height).slice(1)
  : study.variants
    ? variantViews(study.variants, study.groups).slice(1)
    : study.lighting
      ? lightViews(study.lighting, study.groups)
      : []
if (views.length)
  ui('compare').textContent = study.scene
    ? '绘后核验全部场景组合'
    : study.variants
      ? '绘后切换三种表情与两套光照'
      : '绘后切换光向与衬底并保存'
const comparison = views.length > 0 || study.groups?.some((g) => g.compare)
if (comparison) {
  ui('compare').style.display = 'flex'
  ui('compare').checked = true
  if (study.variants || study.scene) ui('compare').disabled = true
}
function stop() {
  stopRequested = true
  paused = false
}
entrypoints.setup({ plugin: { create() {}, destroy: stop }, panels: { live: { show() {}, hide: stop } } })
stopButton.addEventListener('click', stop)
play.addEventListener('click', () => {
  if (running) {
    paused = !paused
    play.textContent = paused ? '继续' : '暂停'
  } else run()
})
async function run() {
  running = true
  stopRequested = paused = false
  play.textContent = '暂停'
  stopButton.disabled = false
  progress(0)
  let phase = '新建',
    doc,
    version,
    ids,
    base,
    paths = 0
  const compare = comparison && (Boolean(study.variants || study.scene) || ui('compare').checked)
  const name = 'Atelier-' + Date.now()
  let groups
  const pauseAt = async (label) => {
    while (paused && !stopRequested) {
      step.textContent = '已暂停 · ' + label
      await delay(150)
    }
    if (stopRequested) throw Error('已停止')
  }
  const audit = { name, host: host.version, frames: 0, history: [], status: 'started' }
  const modal = (commandName, fn) => core.executeAsModal(fn, { commandName, interactive: true })
  const active = (ctx) => {
    if (stopRequested || ctx.isCancelled) throw Error('已停止')
    check(
      doc &&
        app.activeDocument?.id === doc.id &&
        doc.width === study.width &&
        doc.height === study.height &&
        !doc.selection.bounds
    )
  }
  const layerIds = () => Array.from(doc.layers, (l) => l.id)
  const stable = (ctx) => {
    active(ctx)
    check(
      doc.activeHistoryState.id === version &&
        doc.pathItems.length === paths &&
        JSON.stringify(layerIds()) === JSON.stringify(ids) &&
        doc.activeLayers.length === 1 &&
        doc.activeLayers[0].id === ids[0]
    )
  }
  try {
    check(photoshopVersions.includes(host.version))
    const input = await storage.localFileSystem.getPluginFolder()
    const output = await storage.localFileSystem.getDataFolder()
    await modal('Atelier · Live', async (ctx) => {
      if (stopRequested || ctx.isCancelled) throw Error('已停止')
      const old = Array.from(app.documents, (d) => d.id)
      await app.documents.add({
        name,
        width: study.width,
        height: study.height,
        resolution: 72,
        mode: C.NewDocumentMode.RGB,
        fill: C.DocumentFill.WHITE,
        depth: 8,
        profile: 'sRGB IEC61966-2.1',
      })
      // In a multi-tab session add() can return the previously active document.
      // Bind only the unique new tab and require all previous tabs to remain.
      doc = app.activeDocument
      const current = new Set(Array.from(app.documents, (d) => d.id))
      check(
        current.size === old.length + 1 &&
          old.every((id) => current.has(id)) &&
          current.has(doc.id) &&
          !old.includes(doc.id) &&
          doc.name === name &&
          doc.artboards?.length === 0 &&
          doc.mode === 'RGBColorMode' &&
          doc.bitsPerChannel === 'bitDepth8' &&
          doc.colorProfileName === 'sRGB IEC61966-2.1' &&
          doc.layers.length === 1 &&
          doc.layers[0].isBackgroundLayer
      )
      version = doc.activeHistoryState.id
      ids = layerIds()
      base = doc.historyStates.length
      stable(ctx)
      audit.document = doc.id
    })
    for (let i = 0; i < study.layers.length; i++) {
      const layer = study.layers[i],
        slow = ui('slow').checked
      await pauseAt(layer.name)
      phase = layer.name
      step.textContent = phase
      const line = layer.part && geometry.flatten([layer.part], 1 / 16)[0]
      const pen = layer.ink
        ? inkEngine(line, layer.widths, layer.ink, layer.bounds).pen()
        : line
          ? liveNib(line, layer.widths, layer.rgb, layer.bounds)
          : null
      const bytes = pen
        ? null
        : new Uint8Array(await (await input.getEntry(i + '.rgba')).read({ format: storage.formats.binary }))
      if (!pen) check(bytes.length === layer.size)
      const frames = pen ? (slow ? 24 : 8) : 1
      await modal('Atelier · ' + phase, async (ctx) => {
        stable(ctx)
        const token = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: 'Atelier · ' + phase })
        check(token != null && token !== 4294967295)
        let commit = false,
          top
        try {
          stable(ctx)
          top = await doc.createLayer({ name: phase })
          const guard = () => {
            active(ctx)
            check(
              !ids.includes(top.id) &&
                doc.layers[0].id === top.id &&
                doc.activeLayers.length === 1 &&
                doc.activeLayers[0].id === top.id &&
                top.visible &&
                top.name === phase &&
                top.kind === 'pixel' &&
                !top.allLocked &&
                !top.pixelsLocked
            )
          }
          guard()
          if (views.length) finishAlternate(doc, study, i, ids, guard)
          for (let n = 1; n <= frames; n++) {
            await liveWrite(doc, top, layer.bounds, pen ? pen.advance(n / frames) : bytes, guard)
            await liveFrame(doc, guard, n === frames ? 0 : slow ? 38 : 12)
            audit.frames++
          }
          if (pen) {
            const keep = usePaths(doc, guard)
            await keep.draw(phase, [layer.part], true, null, null, true)
            keep.unchanged(true)
          }
          guard()
          check(JSON.stringify(layerIds().slice(1)) === JSON.stringify(ids))
          commit = true
        } finally {
          await ctx.hostControl.resumeHistory(token, commit)
        }
        check(doc.activeHistoryState.id !== version)
        ids.unshift(top.id)
        if (pen) paths++
        version = doc.activeHistoryState.id
        stable(ctx)
        audit.history.push({
          id: version,
          delta: doc.historyStates.length - base,
          layer: top.id,
          paths,
          ...(layer.ink ? { stroke: layer.ink.id, renderer: layer.ink.renderer, frames } : {}),
        })
      })
      if (study.stages?.includes(i + 1)) {
        phase = '分层存档 ' + (i + 1)
        await modal('Atelier · ' + phase, async (ctx) => {
          stable(ctx)
          const file = await output.createFile(name + '-stage-' + (i + 1) + '.psd', { overwrite: false })
          stable(ctx)
          await doc.saveAs.psd(file, { layers: true, embedColorProfile: true }, true)
          stable(ctx)
          audit.stages = audit.stages || []
          audit.stages.push(i + 1)
        })
      }
      progress(i + 1)
      await delay(slow ? 620 : 130)
    }
    if (study.groups) {
      phase = '整理图层组'
      await pauseAt(phase)
      step.textContent = phase
      groups = groupLayout(study, ids)
      await modal('Atelier · Groups', async (ctx) => {
        stable(ctx)
        const token = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: 'Atelier · Groups' })
        check(token != null && token !== 4294967295)
        let next
        try {
          stable(ctx)
          next = await arrangeGroups(doc, groups, ids, () => active(ctx), views.length > 0)
        } finally {
          await ctx.hostControl.resumeHistory(token, !!next)
        }
        ids = next
        version = doc.activeHistoryState.id
        stable(ctx)
        audit.groups = groups.map((g) => ({
          name: g.name,
          id: g.id,
          hidden: g.hidden,
          children: g.items.map((l) => l.id),
        }))
      })
      if (compare) {
        const background = ids[ids.length - 1]
        let baseline
        await modal('Atelier · Baseline', async (ctx) => {
          stable(ctx)
          checkGroups(doc, groups, background)
          baseline = await compositeRGB(doc, () => active(ctx))
          stable(ctx)
        })
        if (views.length) audit.views = []
        for (const view of views) {
          phase = view.name
          await pauseAt(phase)
          step.textContent = '切换 · ' + phase
          let pixels
          await modal('Atelier · ' + phase, async (ctx) => {
            stable(ctx)
            pixels = await reviewVisibility(
              doc,
              ctx,
              view,
              groups,
              background,
              () => active(ctx),
              baseline,
              ui('slow').checked ? 1500 : 500
            )
            stable(ctx)
          })
          const file = name + '-view-' + audit.views.length + '.rgb'
          const entry = await output.createFile(file, { overwrite: false })
          await entry.write(pixels.buffer, { format: storage.formats.binary })
          audit.views.push({ name: phase, file })
          step.textContent = study.scene
            ? '已恢复 · 初始场景'
            : study.variants
              ? '已恢复 · 初始表情与光照'
              : '已恢复 · 左光 · 浅底'
        }
        audit.comparisons = []
        for (const group of groups.filter((g) => g.compare)) {
          phase = group.name
          await pauseAt(phase)
          step.textContent = '暂时隐藏 · ' + phase
          let diff
          await modal('Atelier · Compare', async (ctx) => {
            stable(ctx)
            diff = await reviewGroup(
              doc,
              ctx,
              group,
              groups,
              background,
              () => active(ctx),
              baseline,
              ui('slow').checked ? 1150 : 390
            )
            stable(ctx)
          })
          const { crop, ...stats } = diff
          const proof = { name: phase, ...stats }
          step.textContent = '已恢复 · ' + stats.changed + ' 像素变化'
          if (crop) {
            proof.file = name + '-off-' + audit.comparisons.length + '.rgb'
            const entry = await output.createFile(proof.file, { overwrite: false })
            await entry.write(crop.buffer, { format: storage.formats.binary })
          }
          audit.comparisons.push(proof)
          await delay(ui('slow').checked ? 750 : 300)
        }
      }
    }
    await pauseAt('保存')
    phase = '保存'
    step.textContent = '正在另存分层 PSD'
    await modal('Atelier · PSD', async (ctx) => {
      stable(ctx)
      if (groups) checkGroups(doc, groups, ids[ids.length - 1])
      const file = await output.createFile(name + '.psd', { overwrite: false })
      stable(ctx)
      await doc.saveAs.psd(file, { layers: true, embedColorProfile: true }, false)
      check(
        doc.saved &&
          doc.id === app.activeDocument.id &&
          doc.layers.length === ids.length &&
          doc.pathItems.length === paths
      )
      if (groups) {
        phase = '手修副本'
        const guard = () => active(ctx)
        stable(ctx)
        const copy = await output.createFile(name + '-Paint.psd', { overwrite: false })
        stable(ctx)
        checkGroups(doc, groups, ids[ids.length - 1])
        const target = await prepareBrushLayer(doc, guard)
        const verify = () => {
          guard()
          brushTarget(doc, target.id, target.name)
          checkGroups({ layers: Array.from(doc.layers).slice(1) }, groups, ids[ids.length - 1])
          check(doc.pathItems.length === paths)
        }
        verify()
        await doc.saveAs.psd(copy, { layers: true, embedColorProfile: true }, false)
        verify()
        check(doc.saved)
        audit.handoff = { ...target, file: name + '-Paint.psd' }
      }
      audit.status = 'saved'
      step.textContent =
        '已保存 · ' +
        (groups ? groups.length + ' 组 / ' : '') +
        (study.layers.length + (groups ? 2 : 1)) +
        ' 层 / ' +
        paths +
        ' 路径' +
        (groups ? ' · 已另存手修副本，可直接落笔' : '')
    })
  } catch (e) {
    audit.status = 'stopped'
    audit.phase = phase
    audit.error = String(e)
    step.textContent = stopRequested
      ? '已停止，保留已画图层'
      : '已中止 · ' + phase + ' · ' + String(e.message || e).slice(0, 36)
    console.warn('Atelier Live', phase, String(e))
  } finally {
    try {
      const folder = await storage.localFileSystem.getDataFolder()
      const log = await folder.createFile(name + '.json', { overwrite: false })
      await log.write(JSON.stringify(audit))
    } catch (e) {
      console.warn('Atelier Live report', String(e))
    }
    running = false
    play.textContent = '重新绘制'
    stopButton.disabled = true
  }
}
