// Self-contained review copy. Only the measured A0 image and calibration crop are embedded.
export function review(result, board, native, fallback) {
  const { checks, nativeThumbnail, profiles } = result
  const tally = (obj) => Object.values(obj).filter(Boolean).length + ' / ' + Object.keys(obj).length
  const png = (buf) => 'data:image/png;base64,' + buf.toString('base64')
  const values = profiles.map((p) => p.widths.map(Number))
  const names = ['硬边圆 · 关', '硬边圆 · 开', '压力大小 · 关', '压力大小 · 开']
  const colors = ['#253745', '#8996a2', '#6a91a1', '#087869']
  const grid = [0, 8, 16, 24, 32]
    .map(
      (y) =>
        `<path d="M40 ${194 - y * 5}h432" stroke="#dee4e4"/><text x="27" y="${198 - y * 5}" text-anchor="end">${y}</text>`
    )
    .join('')
  const curves = values
    .map(
      (line, i) =>
        `<polyline stroke="${colors[i]}" stroke-width="${i === 3 ? 3 : 1.8}" fill="none" points="${line.map((w, k) => [40 + k * 24, 194 - w * 5].join(',')).join(' ')}"/>`
    )
    .join('')
  const rows = values
    .map(
      (line, i) =>
        `<tr><th scope="row">${names[i]}</th><td>${line[0].toFixed(2)}</td><td>${line[9].toFixed(2)}</td><td>${line[18].toFixed(2)}</td><td class="readout">${line[9].toFixed(2)}</td></tr>`
    )
    .join('')
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <title>A0 原生画笔实测 · PS Atelier</title><style>
    *{box-sizing:border-box}body{background:#f4f6f4;color:#172d34;font:15px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;margin:0}
    main{max-width:1250px;margin:auto;padding:4vw}header,section,aside{display:grid;align-items:center;gap:3vw}
    header{grid-template-columns:1fr auto;border-bottom:2px solid #193b40;padding-bottom:20px}
    h1,h2,p{margin:0}h1{font-size:clamp(25px,3vw,42px)}h2{font-size:19px}small{letter-spacing:2px;font-weight:700;color:#087869}
    header div:last-child{text-align:right;font-variant-numeric:tabular-nums}strong{color:#087869}b{color:#9e4a18}
    section{grid-template-columns:52fr 48fr;margin:2.6vw 0}img,svg{width:100%;display:block}svg{font:13px "Segoe UI",sans-serif;fill:#506577}
    #track{stroke:#c45122;stroke-width:1.5}input{accent-color:#087869;width:100%;display:block;margin:10px 0 16px}
    table{font-variant-numeric:tabular-nums;width:100%;border-collapse:collapse;text-align:right}
    th,td{padding:7px 3px;border-bottom:1px solid #d6dedd}th:first-child{text-align:left}.readout,#point,tbody tr:last-child{color:#087869;font-weight:700}
    p{color:#566970;margin-top:8px}aside{border-top:1px solid #bbc8c8;padding-top:22px;grid-template-columns:1fr 130px 130px}
    figure{margin:0;text-align:center}figure img{image-rendering:pixelated;border:1px solid #d7dede}
    @media(max-width:790px){section,header{grid-template-columns:1fr}header div:last-child{text-align:left}aside{grid-template-columns:1fr 1fr}aside div{grid-column:span 2}}
    </style><main><header><div><small>PS ATELIER　 /　 A0</small><h1>原生画笔与模拟压力</h1></div>
    <div>主检查通过　<strong>${tally(checks)}</strong><br>原生局部半尺寸读回通过　<b>${tally(nativeThumbnail)}</b></div></header>
    <section><img alt="Photoshop 合成像素读回的四格试笔板" src="${png(board)}">
    <div><h2>沿笔迹测量线宽　/　px</h2>
    <p>按弧长等距取 19 个截面，以透明度加权。前三条曲线接近重合，绿色为开启模拟压力的压力大小预设。</p>
    <svg viewBox="0 0 495 215" role="img" aria-label="四组实测线宽"><g>${grid}${curves}</g><path id="track" d="M256 18V194"/></svg>
    <label for="pos">选择笔迹位置　<span id="point">50%</span></label>
    <input id="pos" type="range" min="0" max="18" step="1" value="9">
    <table><thead><tr><th>预设 · 压力</th><th>5%</th><th>50%</th><th>95%</th><th>当前</th></tr></thead><tbody>${rows}</tbody></table></div></section>
    <aside><div><h2>局部半尺寸读回</h2><p>同一块 128 × 80 区域缩至 64 × 40。对比 Photoshop 直接返回的像素与原尺寸读回后按 Alpha 加权的结果。橙色色块可用于判断内容有无遗漏。</p></div>
    <figure><img alt="原生区域缩略" src="${png(native)}"><figcaption>原生缩略</figcaption></figure>
    <figure><img alt="原尺寸读回后缩小" src="${png(fallback)}"><figcaption>原尺寸缩放</figcaption></figure></aside>
    </main><script>
    const values=${JSON.stringify(values)},slider=document.getElementById('pos')
    slider.oninput=()=>{const k=Number(slider.value)
        document.getElementById('point').textContent=(k+1)*5+'%'
        document.getElementById('track').setAttribute('d','M'+(40+k*24)+' 18V194')
        document.querySelectorAll('.readout').forEach((td,i)=>{td.textContent=values[i][k].toFixed(2)})}
    </script></html>`
}
