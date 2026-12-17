// No commands from the server. Only answer one fresh challenge per connection.
function exchange(config, hostState, round) {
  return new Promise((resolve, reject) => {
    // PS 25.9 rejects a literal IPv4 host in a v5 domain, even when declared.
    let socket
    try {
      socket = new WebSocket('ws://localhost:' + config.port + '/a0/' + config.key)
    } catch (error) {
      reject(new Error(/Permission denied/i.test(String(error)) ? 'permission denied' : 'socket unavailable'))
      return
    }
    let sent = false,
      closed = false
    const timer = setTimeout(() => finish('timeout'), 5000)
    function finish(error) {
      if (closed) return
      closed = true
      clearTimeout(timer)
      if (socket.readyState < 2) socket.close()
      if (error) reject(new Error(error))
      else resolve()
    }
    socket.onerror = () => finish('socket error')
    socket.onclose = () => finish('closed before receipt')
    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data)
        if (!sent && /^[0-9a-f]{32}$/.test(data.challenge)) {
          sent = true
          socket.send(JSON.stringify({ challenge: data.challenge, round, ...hostState() }))
        } else if (sent && data.received === round) {
          socket.send(JSON.stringify({ acknowledged: round }))
          finish()
        } else finish('unexpected frame')
      } catch (e) {
        finish('invalid exchange')
      }
    }
  })
}
