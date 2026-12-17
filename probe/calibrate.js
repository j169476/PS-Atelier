await execute(async (ctx) => {
  check(!app.documents.length, 'Close other documents before testing')
  log.control = typeof ctx.hostControl
  const doc = await newDocument()
  let original
  try {
    original = (await property('tool')).tool._enum
    log.document = [doc.id, doc.mode, doc.bitsPerChannel, doc.colorProfileName]
    log.types = [typeof app.PathPointInfo, typeof ps.PathPointInfo, typeof app.SubPathInfo, C.ToolType.BRUSH]
    await selectTool('paintbrushTool')
    for (const key of ['tool', 'foregroundColor']) {
      try {
        log[key] = await property(key)
      } catch (e) {
        log[key] = String(e)
      }
    }
    await flush()
    let h = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: 'rollback' })
    await doc.createLayer({ name: 'TEMP' })
    await ctx.hostControl.resumeHistory(h, false)
    log.layersAfterRollback = doc.layers.length
  } finally {
    try {
      if (original) await selectTool(original)
    } finally {
      if (app.documents.length === 1 && app.activeDocument.id === doc.id) await doc.closeWithoutSaving()
    }
  }
})
