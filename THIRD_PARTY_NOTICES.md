# 第三方许可与来源

**简体中文** · [English](THIRD_PARTY_NOTICES.en.md)

[MIT](LICENSE) 适用于 PS Atelier 自有代码、配套文档和本项目编写的两份基础 Skill。外部依赖、产品、用户素材及链接目标保留各自的权利声明与许可。此源码发行包不分发 npm 安装目录、Adobe 产品、画笔、图像、模型或打包好的插件。

## 本地构建

- npm 依赖由 [package-lock.json](package-lock.json) 固定版本、归档 URL 与完整性摘要。下表按包名、版本和用途合并重复安装位置。许可列采用安装包声明，适用条款、作者和版权信息见各版本的 LICENSE、NOTICE 和源码头。再分发含有上游代码的构建产物时应一并保留相应声明。
- [面板构建脚本](scripts/panel.mjs) 在本机读取 TweetNaCl.js 1.0.3 的 `nacl-fast.js`（[Unlicense](https://github.com/dchest/tweetnacl-js/blob/v1.0.3/LICENSE)），特定模式还读取下述 Clipper。生成的面板包含本机配置，应留在本机。
- ¹ `clipper-lib` 6.4.2 的 npm 许可字段写作 BSL。该版本 `clipper.js` 文件头指向 [Boost Software License 1.0](https://www.boost.org/LICENSE_1_0.txt)，原作者 Angus Johnson，JavaScript 移植作者 Timo。内含 Tom Wu 的 JSBN 代码，保留其[单独声明](https://www-cs-students.stanford.edu/~tjw/jsbn/LICENSE)。具体内容见[该版本源码头](https://unpkg.com/clipper-lib@6.4.2/clipper.js)。
- [Adobe Photoshop](https://www.adobe.com/products/photoshop.html) 和 [Adobe UXP Developer Tools CLI](https://github.com/adobe-uxp/devtools-cli) 由操作者自行取得并遵守适用条款。项目不提供产品授权或开发服务。Node.js、Python、Git 与可选 MCP 客户端也由操作者另行安装。
- 文档引用外部资料仅供阅读。外部包、笔刷库及输入的图像仍受各自许可约束。

## 锁定依赖清单

| 包和版本页面 | 版本 | 用途 | 上游声明 |
| --- | --- | --- | --- |
| [@hono/node-server](https://www.npmjs.com/package/@hono/node-server/v/2.1.12) | 2.1.12 | 传递 | MIT |
| [@modelcontextprotocol/sdk](https://www.npmjs.com/package/@modelcontextprotocol/sdk/v/1.32.2) | 1.32.2 | 直接 | MIT |
| [accepts](https://www.npmjs.com/package/accepts/v/2.0.0) | 2.0.0 | 传递 | MIT |
| [ag-psd](https://www.npmjs.com/package/ag-psd/v/34.2.6) | 34.2.6 | 直接 | MIT |
| [ajv-formats](https://www.npmjs.com/package/ajv-formats/v/3.0.1) | 3.0.1 | 传递 | MIT |
| [ajv](https://www.npmjs.com/package/ajv/v/8.20.0) | 8.20.0 | 传递 | MIT |
| [base64-js](https://www.npmjs.com/package/base64-js/v/1.5.1) | 1.5.1 | 传递 | MIT |
| [body-parser](https://www.npmjs.com/package/body-parser/v/2.4.0) | 2.4.0 | 传递 | MIT |
| [bytes](https://www.npmjs.com/package/bytes/v/3.1.2) | 3.1.2 | 传递 | MIT |
| [call-bind-apply-helpers](https://www.npmjs.com/package/call-bind-apply-helpers/v/1.0.2) | 1.0.2 | 传递 | MIT |
| [call-bound](https://www.npmjs.com/package/call-bound/v/1.0.4) | 1.0.4 | 传递 | MIT |
| [clipper-lib](https://www.npmjs.com/package/clipper-lib/v/6.4.2) | 6.4.2 | 直接 | BSL¹ |
| [content-disposition](https://www.npmjs.com/package/content-disposition/v/2.0.1) | 2.0.1 | 传递 | MIT |
| [content-type](https://www.npmjs.com/package/content-type/v/1.0.5) | 1.0.5 | 传递 | MIT |
| [content-type](https://www.npmjs.com/package/content-type/v/2.1.0) | 2.1.0 | 传递 | MIT |
| [cookie-signature](https://www.npmjs.com/package/cookie-signature/v/1.2.2) | 1.2.2 | 传递 | MIT |
| [cookie](https://www.npmjs.com/package/cookie/v/0.7.2) | 0.7.2 | 传递 | MIT |
| [cors](https://www.npmjs.com/package/cors/v/2.8.6) | 2.8.6 | 传递 | MIT |
| [cross-spawn](https://www.npmjs.com/package/cross-spawn/v/7.1.2) | 7.1.2 | 传递 | MIT |
| [debug](https://www.npmjs.com/package/debug/v/4.4.3) | 4.4.3 | 传递 | MIT |
| [depd](https://www.npmjs.com/package/depd/v/2.0.0) | 2.0.0 | 传递 | MIT |
| [dunder-proto](https://www.npmjs.com/package/dunder-proto/v/1.0.1) | 1.0.1 | 传递 | MIT |
| [ee-first](https://www.npmjs.com/package/ee-first/v/1.1.1) | 1.1.1 | 传递 | MIT |
| [encodeurl](https://www.npmjs.com/package/encodeurl/v/2.0.3) | 2.0.3 | 传递 | MIT |
| [es-define-property](https://www.npmjs.com/package/es-define-property/v/1.0.1) | 1.0.1 | 传递 | MIT |
| [es-errors](https://www.npmjs.com/package/es-errors/v/1.3.0) | 1.3.0 | 传递 | MIT |
| [es-object-atoms](https://www.npmjs.com/package/es-object-atoms/v/1.1.2) | 1.1.2 | 传递 | MIT |
| [escape-html](https://www.npmjs.com/package/escape-html/v/1.0.3) | 1.0.3 | 传递 | MIT |
| [etag](https://www.npmjs.com/package/etag/v/1.8.1) | 1.8.1 | 传递 | MIT |
| [eventsource-parser](https://www.npmjs.com/package/eventsource-parser/v/3.1.1) | 3.1.1 | 传递 | MIT |
| [eventsource](https://www.npmjs.com/package/eventsource/v/3.0.7) | 3.0.7 | 传递 | MIT |
| [express-rate-limit](https://www.npmjs.com/package/express-rate-limit/v/8.7.6) | 8.7.6 | 传递 | MIT |
| [express](https://www.npmjs.com/package/express/v/5.3.0) | 5.3.0 | 传递 | MIT |
| [fast-deep-equal](https://www.npmjs.com/package/fast-deep-equal/v/3.1.3) | 3.1.3 | 传递 | MIT |
| [fast-uri](https://www.npmjs.com/package/fast-uri/v/3.1.9) | 3.1.9 | 传递 | BSD-3-Clause |
| [finalhandler](https://www.npmjs.com/package/finalhandler/v/2.1.1) | 2.1.1 | 传递 | MIT |
| [forwarded](https://www.npmjs.com/package/forwarded/v/0.2.0) | 0.2.0 | 传递 | MIT |
| [fresh](https://www.npmjs.com/package/fresh/v/2.0.0) | 2.0.0 | 传递 | MIT |
| [function-bind](https://www.npmjs.com/package/function-bind/v/1.1.2) | 1.1.2 | 传递 | MIT |
| [get-intrinsic](https://www.npmjs.com/package/get-intrinsic/v/1.3.0) | 1.3.0 | 传递 | MIT |
| [get-proto](https://www.npmjs.com/package/get-proto/v/1.0.1) | 1.0.1 | 传递 | MIT |
| [gopd](https://www.npmjs.com/package/gopd/v/1.2.0) | 1.2.0 | 传递 | MIT |
| [has-symbols](https://www.npmjs.com/package/has-symbols/v/1.1.0) | 1.1.0 | 传递 | MIT |
| [hasown](https://www.npmjs.com/package/hasown/v/2.0.4) | 2.0.4 | 传递 | MIT |
| [hono](https://www.npmjs.com/package/hono/v/4.13.27) | 4.13.27 | 传递 | MIT |
| [http-errors](https://www.npmjs.com/package/http-errors/v/2.0.1) | 2.0.1 | 传递 | MIT |
| [iconv-lite](https://www.npmjs.com/package/iconv-lite/v/0.7.3) | 0.7.3 | 传递 | MIT |
| [inherits](https://www.npmjs.com/package/inherits/v/2.0.4) | 2.0.4 | 传递 | ISC |
| [ip-address](https://www.npmjs.com/package/ip-address/v/10.7.7) | 10.7.7 | 传递 | MIT |
| [ipaddr.js](https://www.npmjs.com/package/ipaddr.js/v/1.9.1) | 1.9.1 | 传递 | MIT |
| [is-promise](https://www.npmjs.com/package/is-promise/v/4.0.0) | 4.0.0 | 传递 | MIT |
| [isexe](https://www.npmjs.com/package/isexe/v/2.0.0) | 2.0.0 | 传递 | ISC |
| [jose](https://www.npmjs.com/package/jose/v/6.3.1) | 6.3.1 | 传递 | MIT |
| [json-schema-traverse](https://www.npmjs.com/package/json-schema-traverse/v/1.0.0) | 1.0.0 | 传递 | MIT |
| [json-schema-typed](https://www.npmjs.com/package/json-schema-typed/v/8.0.2) | 8.0.2 | 传递 | BSD-2-Clause |
| [math-intrinsics](https://www.npmjs.com/package/math-intrinsics/v/1.1.0) | 1.1.0 | 传递 | MIT |
| [media-typer](https://www.npmjs.com/package/media-typer/v/1.1.1) | 1.1.1 | 传递 | MIT |
| [merge-descriptors](https://www.npmjs.com/package/merge-descriptors/v/2.0.0) | 2.0.0 | 传递 | MIT |
| [mime-db](https://www.npmjs.com/package/mime-db/v/1.54.0) | 1.54.0 | 传递 | MIT |
| [mime-types](https://www.npmjs.com/package/mime-types/v/3.0.2) | 3.0.2 | 传递 | MIT |
| [ms](https://www.npmjs.com/package/ms/v/2.1.3) | 2.1.3 | 传递 | MIT |
| [negotiator](https://www.npmjs.com/package/negotiator/v/1.1.0) | 1.1.0 | 传递 | MIT |
| [object-assign](https://www.npmjs.com/package/object-assign/v/4.1.1) | 4.1.1 | 传递 | MIT |
| [object-inspect](https://www.npmjs.com/package/object-inspect/v/1.14.0) | 1.14.0 | 传递 | MIT |
| [on-finished](https://www.npmjs.com/package/on-finished/v/2.4.2) | 2.4.2 | 传递 | MIT |
| [once](https://www.npmjs.com/package/once/v/1.4.0) | 1.4.0 | 传递 | ISC |
| [pako](https://www.npmjs.com/package/pako/v/2.1.0) | 2.1.0 | 传递 | (MIT AND Zlib) |
| [parseurl](https://www.npmjs.com/package/parseurl/v/1.3.3) | 1.3.3 | 传递 | MIT |
| [path-key](https://www.npmjs.com/package/path-key/v/3.1.1) | 3.1.1 | 传递 | MIT |
| [path-to-regexp](https://www.npmjs.com/package/path-to-regexp/v/8.4.2) | 8.4.2 | 传递 | MIT |
| [pkce-challenge](https://www.npmjs.com/package/pkce-challenge/v/5.0.2) | 5.0.2 | 传递 | MIT |
| [pngjs](https://www.npmjs.com/package/pngjs/v/7.0.0) | 7.0.0 | 直接 | MIT |
| [prettier](https://www.npmjs.com/package/prettier/v/3.10.3) | 3.10.3 | 开发 | MIT |
| [proxy-addr](https://www.npmjs.com/package/proxy-addr/v/2.0.8) | 2.0.8 | 传递 | MIT |
| [qs](https://www.npmjs.com/package/qs/v/6.17.2) | 6.17.2 | 传递 | BSD-3-Clause |
| [range-parser](https://www.npmjs.com/package/range-parser/v/1.3.0) | 1.3.0 | 传递 | MIT |
| [raw-body](https://www.npmjs.com/package/raw-body/v/3.0.2) | 3.0.2 | 传递 | MIT |
| [require-from-string](https://www.npmjs.com/package/require-from-string/v/2.0.2) | 2.0.2 | 传递 | MIT |
| [router](https://www.npmjs.com/package/router/v/2.3.0) | 2.3.0 | 传递 | MIT |
| [safer-buffer](https://www.npmjs.com/package/safer-buffer/v/2.1.2) | 2.1.2 | 传递 | MIT |
| [send](https://www.npmjs.com/package/send/v/1.2.1) | 1.2.1 | 传递 | MIT |
| [serve-static](https://www.npmjs.com/package/serve-static/v/2.2.1) | 2.2.1 | 传递 | MIT |
| [setprototypeof](https://www.npmjs.com/package/setprototypeof/v/1.2.0) | 1.2.0 | 传递 | ISC |
| [shebang-command](https://www.npmjs.com/package/shebang-command/v/2.0.0) | 2.0.0 | 传递 | MIT |
| [shebang-regex](https://www.npmjs.com/package/shebang-regex/v/3.0.0) | 3.0.0 | 传递 | MIT |
| [side-channel-list](https://www.npmjs.com/package/side-channel-list/v/1.0.1) | 1.0.1 | 传递 | MIT |
| [side-channel-map](https://www.npmjs.com/package/side-channel-map/v/1.0.1) | 1.0.1 | 传递 | MIT |
| [side-channel-weakmap](https://www.npmjs.com/package/side-channel-weakmap/v/1.0.2) | 1.0.2 | 传递 | MIT |
| [side-channel](https://www.npmjs.com/package/side-channel/v/1.1.1) | 1.1.1 | 传递 | MIT |
| [statuses](https://www.npmjs.com/package/statuses/v/2.0.2) | 2.0.2 | 传递 | MIT |
| [toidentifier](https://www.npmjs.com/package/toidentifier/v/1.0.1) | 1.0.1 | 传递 | MIT |
| [tweetnacl](https://www.npmjs.com/package/tweetnacl/v/1.0.3) | 1.0.3 | 直接 | Unlicense |
| [type-is](https://www.npmjs.com/package/type-is/v/2.1.0) | 2.1.0 | 传递 | MIT |
| [unpipe](https://www.npmjs.com/package/unpipe/v/1.0.0) | 1.0.0 | 传递 | MIT |
| [vary](https://www.npmjs.com/package/vary/v/1.1.2) | 1.1.2 | 传递 | MIT |
| [which](https://www.npmjs.com/package/which/v/2.0.2) | 2.0.2 | 传递 | ISC |
| [wrappy](https://www.npmjs.com/package/wrappy/v/1.0.2) | 1.0.2 | 传递 | ISC |
| [ws](https://www.npmjs.com/package/ws/v/8.23.2) | 8.23.2 | 直接 | MIT |
| [zod-to-json-schema](https://www.npmjs.com/package/zod-to-json-schema/v/3.25.2) | 3.25.2 | 传递 | ISC |
| [zod](https://www.npmjs.com/package/zod/v/4.6.7) | 4.6.7 | 直接 | MIT |
