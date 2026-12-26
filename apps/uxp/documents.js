// Only included in a locally opted-in build. The caller cannot supply paths,
// descriptors or arbitrary storage. Only one work PSD can be owned.
function createDocuments(config, jobs) {
  const { app, core, constants: C } = require('photoshop')
  const { storage, host } = require('uxp')
  const path = (value) => String(value).replace(/\\/g, '/')
  const assert = (ok, code = 'PROTECTED') => {
    if (!ok) throw Error(code)
  }
  const result = (request) => ({ id: request.id, host: host.version })
  let owned = null
  let last = null
  // The collection can lag behind the DOM call. Only re-read identities.
  // No retry is allowed for create, duplicate, save, open or close.
  async function checkWhite(doc) {
    assert(
      doc.saved &&
        doc.layers.length === 1 &&
        doc.layers[0].isBackgroundLayer &&
        doc.pathItems.length === 0 &&
        doc.width === 1024 &&
        doc.height === 1024 &&
        !doc.selection.bounds
    )
    const pixels = await require('photoshop').imaging.getPixels({
      documentID: doc.id,
      sourceBounds: { left: 0, top: 0, right: 1024, bottom: 1024 },
      componentSize: 8,
      colorSpace: 'RGB',
      colorProfile: 'sRGB IEC61966-2.1',
      applyAlpha: false,
    })
    const im = pixels.imageData
    try {
      assert(pixels.level === 0 && im?.width === 1024 && im.height === 1024 && [3, 4].includes(im.components))
      const bytes = new Uint8Array(await im.getData({ chunky: true }))
      assert(bytes.length === 1048576 * im.components && bytes.every((v) => v === 255))
    } finally {
      if (im) im.dispose()
    }
  }
  async function confirmOpened(returned, prior, name, fresh, active, blankSource = null) {
    const expected = fresh ? name.slice(0, -4) : name
    for (let i = 0; i < 8; i++) {
      assert(active(), 'BUSY')
      let observed
      try {
        // Even a property getter can throw while Photoshop updates its DOM.
        const docs = Array.from(app.documents)
        const extra = docs.filter((d) => !prior.includes(d.id))
        if (
          extra.length === 1 &&
          docs.length === prior.length + 1 &&
          prior.every((id) => docs.some((d) => d.id === id))
        ) {
          const doc = extra[0]
          observed = {
            doc,
            id: doc.id,
            returned: returned ? returned.id : doc.id,
            name: doc.name,
            active: app.activeDocument.id,
          }
        }
      } catch {
        console.warn('Atelier phase identity unavailable', i + 1)
      }
      if (observed) {
        const { doc, id, returned: reported, name: actual, active: current } = observed
        assert(Number.isInteger(id), 'STALE_BINDING')
        if (expected === actual && current === id && active()) {
          // PS 25.9 can return the old source object from documents.add when
          // minimized. Only accept the independently identified NEW white tab.
          if (reported !== id) {
            assert(
              fresh &&
                blankSource &&
                prior.length === 1 &&
                reported === prior[0] &&
                reported === blankSource &&
                !prior.includes(id) &&
                returned.saved &&
                path(returned.path) === config.target,
              'STALE_BINDING'
            )
            await checkWhite(doc)
            assert(
              app.documents.length === 2 && app.activeDocument.id === id && doc.name === expected && active(),
              'STALE_BINDING'
            )
          }
          return doc
        }
      }
      if (i < 7) await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw Error('STALE_BINDING')
  }
  function safeContent(doc, origin, added = [], restoredLayers = 0, retained = 0) {
    const blank = origin === 'new'
    assert(
      doc.width === 1024 &&
        doc.height === 1024 &&
        doc.artboards?.length === 0 &&
        doc.bitsPerChannel === 'bitDepth8' &&
        doc.mode === 'RGBColorMode' &&
        doc.colorProfileName === 'sRGB IEC61966-2.1' &&
        doc.layers.length === (blank ? 1 : 18) + added.length + restoredLayers &&
        added.every((id, i) => doc.layers[i].id === id) &&
        Number.isInteger(retained) &&
        retained >= 0 &&
        retained <= restoredLayers + added.length &&
        (!retained || config.pathFill === true) &&
        doc.pathItems.length === (blank ? 0 : 4) + retained &&
        Array.from(doc.layers).every((l) => l.kind === 'pixel' || l.kind === 'text'),
      'UNSUPPORTED_CONTENT'
    )
  }
  function currentWork() {
    if (!owned) return null
    const d = Array.from(app.documents).find((doc) => doc.id === owned.id)
    if (!d) {
      owned = null
      return null
    }
    assert(d.name === owned.name && path(d.path) === owned.target, 'STALE_BINDING')
    assert(
      (owned.added?.length ? !d.saved : d.saved) && String(d.activeHistoryState.id) === owned.version,
      'STALE_REVISION'
    )
    safeContent(d, owned.origin, owned.added, owned.restoredLayers, owned.retained)
    return d
  }
  async function snapshot(request) {
    const work = currentWork()
    const report = await readPhotoshop(request)
    if (report.error) throw Error(report.error)
    if (work) {
      const extra = await readPhotoshop({ ...request, target: owned.target, owned })
      assert(!extra.error && extra.docs?.length === 1, 'STALE_BINDING')
      report.docs.push(extra.docs[0])
    }
    return report
  }
  function rejection(request, error) {
    const allowed = [
      'STALE_BINDING',
      'STALE_REVISION',
      'PROTECTED',
      'WORK_EXISTS',
      'BUSY',
      'UNSUPPORTED_CONTENT',
      'ACCESS_DENIED',
    ]
    return { ...result(request), error: allowed.includes(error.message) ? error.message : 'UNVERIFIED' }
  }
  async function read(request, receive) {
    try {
      if (request.bounds) {
        if (currentWork() && request.key === request.instance + ':' + owned.id)
          return readPhotoshop({ ...request, target: owned.target, owned }, receive)
        return readPhotoshop(request, receive)
      }
      const reply = await snapshot(request)
      last = { session: request.instance, stamp: JSON.stringify(reply.docs) }
      return reply
    } catch (e) {
      last = null
      return rejection(request, e)
    }
  }
  async function change(request, args, alive) {
    let attempted = false
    let phase = 'preflight'
    let response
    try {
      const { action, workKey, origin, restoredLayers = 0, restoredPaths = 0 } = args
      const fresh = action === 'new' || action === 'copy'
      const bound = action === 'close' || action === 'copy'
      assert(
        config.documents === true &&
          photoshopVersions.includes(host.version) &&
          args.op === 'document' &&
          ['new', 'copy', 'open', 'close'].includes(action) &&
          ['new', 'copy'].includes(origin) &&
          (!fresh || action === origin) &&
          typeof workKey === 'string' &&
          /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(workKey) &&
          Number.isInteger(restoredLayers) &&
          restoredLayers >= 0 &&
          restoredLayers <= 8 &&
          (!restoredLayers || (!fresh && config.paint)) &&
          Number.isInteger(restoredPaths) &&
          restoredPaths >= 0 &&
          restoredPaths <= restoredLayers &&
          (!restoredPaths || config.pathFill === true) &&
          Object.keys(args)
            .filter((k) => k !== 'restoredLayers' && k !== 'restoredPaths')
            .sort()
            .join(',') === (bound ? 'action,key,op,origin,version,workKey' : 'action,op,origin,workKey')
      )
      const before = last
      last = null
      assert(before?.session === request.instance, 'STALE_BINDING')
      // Some host builds wrap exceptions from executeAsModal. Refuse an
      // already crowded workspace here, then re-check inside the modal.
      assert(app.documents.length === JSON.parse(before.stamp).length)
      const name = 'atelier-' + workKey + '.psd'
      const target = config.data + '/' + name
      await core.executeAsModal(
        async (ctx) => {
          assert(alive() && !ctx.isCancelled, 'BUSY')
          const { docs } = await snapshot(request)
          assert(JSON.stringify(docs) === before.stamp, 'STALE_REVISION')
          // Any unrelated tab, including a second document of the same name, is a stop.
          assert(app.documents.length === docs.length)
          if (action !== 'close') assert(!owned && docs.length <= 1, 'BUSY')
          let existing
          if (bound) {
            const exact = docs.find((d) => d.key === args.key)
            assert(exact && exact.version === args.version, 'STALE_REVISION')
            existing = app.activeDocument
            assert(request.instance + ':' + existing.id === args.key && existing.saved, 'STALE_BINDING')
            if (action === 'copy') {
              assert(!exact.work && path(existing.path) === config.target)
              safeContent(existing, 'copy')
            } else {
              assert(
                owned &&
                  !owned.added?.length &&
                  owned.key === workKey &&
                  owned.origin === origin &&
                  existing.id === owned.id &&
                  exact.work?.key === workKey &&
                  owned.target === target
              )
            }
          }
          assert(alive() && !ctx.isCancelled, 'BUSY')

          let entry
          try {
            const root = await storage.localFileSystem.getDataFolder()
            assert(path(root.nativePath) === config.data, 'ACCESS_DENIED')
            const files = (await root.getEntries()).filter((e) => e.name.toLowerCase() === name)
            if (fresh) {
              assert(files.length === 0, 'WORK_EXISTS')
              entry = await root.createFile(name, { overwrite: false })
            } else {
              assert(files.length === 1 && files[0].isFile, 'ACCESS_DENIED')
              entry = files[0]
            }
            assert(path(entry.nativePath) === target, 'ACCESS_DENIED')
          } catch (e) {
            throw Error(e.message === 'WORK_EXISTS' ? 'WORK_EXISTS' : 'ACCESS_DENIED')
          }
          const prior = Array.from(app.documents).map((d) => d.id)
          attempted = true
          phase = action
          if (action === 'close') {
            await existing.closeWithoutSaving()
            assert(!Array.from(app.documents).some((d) => d.id === owned.id))
            owned = null
          } else {
            let doc
            if (action === 'open') doc = await app.open(entry)
            else if (action === 'copy') doc = await existing.duplicate('atelier-' + workKey, false)
            else
              doc = await app.documents.add({
                name: 'atelier-' + workKey,
                width: 1024,
                height: 1024,
                resolution: 72,
                mode: C.NewDocumentMode.RGB,
                fill: C.DocumentFill.WHITE,
                depth: 8,
                profile: 'sRGB IEC61966-2.1',
              })
            phase = 'confirm-' + action
            const blankSource =
              action === 'new' &&
              docs.length === 1 &&
              !docs[0].work &&
              docs[0].key === request.instance + ':' + prior[0]
                ? prior[0]
                : null
            doc = await confirmOpened(doc, prior, name, fresh, () => alive() && !ctx.isCancelled, blankSource)
            phase = 'content'
            safeContent(doc, origin, [], restoredLayers, restoredPaths)
            if (fresh) {
              assert(alive() && !ctx.isCancelled)
              phase = 'save'
              await doc.saveAs.psd(entry, { layers: true, embedColorProfile: true }, false)
            }
            phase = 'identity'
            assert(doc.saved && path(doc.path) === target && doc.name === name)
            owned = {
              ...(config.paint ? { added: [], restoredLayers, retained: restoredPaths } : {}),
              id: doc.id,
              key: workKey,
              name,
              target,
              origin,
              version: String(doc.activeHistoryState.id),
            }
          }
          phase = 'read-back'
          response = await snapshot(request)
          phase = 'source-check'
          const sources = (list) => JSON.stringify(list.filter((d) => !d.work))
          assert(sources(response.docs) === sources(docs))
        },
        { commandName: 'PS Atelier · Isolated document' }
      )
      assert(response)
      return response
    } catch (e) {
      if (attempted) {
        console.warn(
          'Atelier document unconfirmed',
          phase,
          Number.isInteger(e.number) ? e.number : 0,
          e.name,
          String(e.stack || '').match(/main\.js:\d+:\d+/)?.[0] || ''
        )
        return { ...result(request), error: 'UNKNOWN' }
      }
      if (e.number === 9) return { ...result(request), error: 'BUSY' }
      return rejection(request, e)
    }
  }
  async function paint(request, args, alive) {
    let attempted = false
    let proof
    try {
      assert(
        config.paint === true &&
          photoshopVersions.includes(host.version) &&
          args.op === 'paint' &&
          Object.keys(args).sort().join(',') ===
            'expiresAt,key,op,operations,requestId,ticket,version,workKey'
      )
      const before = last
      last = null
      assert(owned && owned.key === args.workKey && owned.added.length + (owned.restoredLayers ?? 0) < 8)
      assert(
        before?.session === request.instance && request.instance + ':' + owned.id === args.key,
        'STALE_BINDING'
      )
      assert(args.version === owned.version, 'STALE_REVISION')
      assert(
        Number.isSafeInteger(args.expiresAt) &&
          args.expiresAt > Date.now() &&
          args.expiresAt <= Date.now() + 90000,
        'PLAN_EXPIRED'
      )
      const plane = preparePlane(
        args.operations,
        config.pathFill === true,
        config.brushes === true,
        config.outlines === true
      )
      const trialOps = plane.brush
        ? [
            { ...args.operations[0], name: 'Trial ' + args.requestId },
            {
              ...args.operations[1],
              keep: false,
              curve: [
                [72, 342],
                [192, 48],
                [320, 472],
                [440, 182],
              ],
            },
          ]
        : null
      const trial = trialOps ? { ...preparePlane(trialOps, true, true), trial: true } : null
      const persist = await jobs.reserve(args)
      await core.executeAsModal(
        async (ctx) => {
          assert(alive() && !ctx.isCancelled, 'BUSY')
          const state = await snapshot(request)
          assert(before.stamp === JSON.stringify(state.docs), 'STALE_REVISION')
          const doc = currentWork()
          assert(
            doc && app.documents.length === state.docs.length && app.activeDocument.id === doc.id,
            'INACTIVE'
          )
          assert(
            owned.key === args.workKey && owned.version === args.version && !doc.selection.bounds,
            'STALE_REVISION'
          )
          const perform = (ops, buffer) =>
            performPaint(
              ctx,
              doc,
              ops,
              buffer,
              alive,
              args.expiresAt,
              async () => {
                if (!attempted) {
                  attempted = true
                  await persist.start()
                }
              },
              args.requestId
            )
          if (trial) {
            await brushes.preflight(args.operations[1])
            const result = await perform(trialOps, trial)
            assert(result.outcome === 'rolledBack')
            if (!trial.measured || !brushes.acceptTrial(args.operations[1], trial.measured)) {
              proof = { ...result, trialFailed: true }
            } else {
              assert(
                currentWork()?.id === doc.id &&
                  before.stamp === JSON.stringify((await snapshot(request)).docs)
              )
              proof = await perform(args.operations, plane)
              proof.trialWidths = trial.measured
            }
          } else proof = await perform(args.operations, plane)
          if (proof.outcome === 'committed') {
            owned.added.unshift(Number(proof.layerKey))
            owned.retained = (owned.retained ?? 0) + (plane.retainedPaths ?? 0)
            owned.version = String(doc.activeHistoryState.id)
          }
          const docs = (await snapshot(request)).docs
          const fingerprint = await jobs.fingerprint(request, owned, docs)
          const { id, version, added, origin } = owned
          await persist.finish({
            id,
            version,
            added,
            origin,
            restoredLayers: owned.restoredLayers ?? 0,
            retained: owned.retained ?? 0,
            fingerprint,
            proof,
          })
          proof = { ...proof, docs, ticket: args.ticket }
        },
        { commandName: 'PS Atelier · Paint' }
      )
      assert(proof?.docs)
      return { ...result(request), proof }
    } catch (e) {
      if (attempted) {
        console.warn(
          'Atelier paint unconfirmed',
          e.name,
          String(e.stack || '').match(/main\.js:\d+:\d+/)?.[0] || ''
        )
        return { ...result(request), error: 'UNKNOWN' }
      }
      if (!alive() || e.message === 'CANCELLED') return { ...result(request), error: 'CANCELLED' }
      if (e.number === 9) return { ...result(request), error: 'BUSY' }
      if (
        [
          'PLAN_EXPIRED',
          'INACTIVE',
          'BRUSH_MISSING',
          'BRUSH_AMBIGUOUS',
          'BRUSH_STATE',
          'STALE_ASSET',
        ].includes(e.message)
      )
        return { ...result(request), error: e.message }
      return rejection(request, e)
    }
  }
  async function reconcile(request, args, alive) {
    last = null
    const previous = owned
    try {
      assert(
        config.paint === true &&
          photoshopVersions.includes(host.version) &&
          args.op === 'reconcile' &&
          Object.keys(args).sort().join(',') === 'op,requestId,ticket,workKey'
      )
      const saved = await jobs.load(args)
      const { id, origin, version, added, proof, fingerprint, ticket, workKey } = saved
      const name = 'atelier-' + workKey + '.psd'
      const target = config.data + '/' + name
      let reply
      await core.executeAsModal(
        async (ctx) => {
          assert(
            alive() && !ctx.isCancelled && (!previous || (previous.id === id && previous.key === workKey))
          )
          assert(app.activeDocument?.id === id, 'INACTIVE')
          owned = {
            id,
            origin,
            version,
            added,
            restoredLayers: saved.restoredLayers ?? 0,
            retained: saved.retained ?? 0,
            name,
            key: workKey,
            target,
          }
          const { docs } = await snapshot(request)
          assert(app.documents.length === docs.length && docs.some((d) => d.work?.active))
          assert(fingerprint === (await jobs.fingerprint(request, owned, docs)), 'STALE_REVISION')
          assert(alive() && !ctx.isCancelled && currentWork()?.id === id && app.activeDocument.id === id)
          reply = { ...result(request), proof: { ...proof, docs, ticket } }
        },
        { commandName: 'PS Atelier · Verify receipt' }
      )
      assert(reply)
      return reply
    } catch (e) {
      owned = previous
      return {
        ...result(request),
        error: ['STALE_REVISION', 'STALE_BINDING', 'INACTIVE'].includes(e.message) ? e.message : 'UNKNOWN',
      }
    }
  }
  const checkpoint = config.paint
    ? checkpointController(config, {
        snapshot,
        currentWork,
        confirmOpened,
        getOwned: () => owned,
        getLast: () => last,
      })
    : null
  return { read, change, paint, reconcile, checkpoint }
}
