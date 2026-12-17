// A one-shot PS script has no persistent panel or background lifetime.
try {
  log.host = { version: uxp.host.version, language: uxp.host.uiLocale }
  await flush()
  for (const round of [1, 2]) {
    const start = Date.now()
    await exchange(
      run,
      () => ({ version: uxp.host.version, documents: app.documents.length, state: 'script' }),
      round
    )
    log.steps.push({ round, ms: Date.now() - start })
    await flush()
  }
  log.status = 'completed'
} catch (e) {
  log.status = 'failed'
  log.error = describe(e)
}
log.finished = new Date().toISOString()
await flush()
