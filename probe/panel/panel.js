const { host, entrypoints } = require('uxp')
const { app } = require('photoshop')
const status = document.getElementById('status')
const begin = document.getElementById('begin')
let state = 'hidden'
// Lifecycle callbacks are observations, not proof of desktop visibility.
const trace = (event) => console.log('PS Atelier Q10', event, new Date().toISOString())
entrypoints.setup({
  panels: {
    atelierLink: {
      show() {
        state = 'visible'
        trace('show')
      },
      hide() {
        state = 'hidden'
        trace('hide')
      },
      destroy() {
        state = 'hidden'
        trace('destroy')
      },
    },
  },
})
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function testConnection() {
  if (begin.disabled) return
  begin.disabled = true
  trace('start')
  try {
    status.textContent = '10 秒后开始'
    await pause(10000)
    for (const round of [1, 2]) {
      await exchange(pair, () => ({ version: host.version, documents: app.documents.length, state }), round)
      trace('received-' + round)
      status.textContent = '第 ' + round + ' 次连接已确认'
      if (round === 1) await pause(1500)
    }
  } catch (e) {
    status.textContent = '未通过 · ' + String(e)
  }
}
begin.addEventListener('click', testConnection)
if (pair.onLoad) testConnection()
