# Third-party licenses and sources

[简体中文](THIRD_PARTY_NOTICES.md) · **English**

The [MIT License](LICENSE) covers PS Atelier's own code, documentation and two base skills. External dependencies, products, user assets and linked resources retain their respective notices and licenses. The source distribution excludes installed npm packages, Adobe products, brushes, images, models and packaged plugins.

## Local builds

- [package-lock.json](package-lock.json) pins npm versions, archive URLs and integrity hashes. The table groups duplicate installation paths by package, version and use. The license column reports the package declaration. See the LICENSE and NOTICE files and source headers for the applicable terms, authors and copyrights of each version. Preserve the relevant notices when redistributing builds that include upstream code.
- The [panel builder](scripts/panel.mjs) reads the local copy of `nacl-fast.js` from TweetNaCl.js 1.0.3 ([Unlicense](https://github.com/dchest/tweetnacl-js/blob/v1.0.3/LICENSE)). Some modes also read Clipper, described below. Generated panels contain local configuration and should stay on the machine that built them.
- ¹ The npm license field for `clipper-lib` 6.4.2 reads BSL. The header in `clipper.js` refers to the [Boost Software License 1.0](https://www.boost.org/LICENSE_1_0.txt). Angus Johnson wrote the original library and Timo ported it to JavaScript. The bundled JSBN code by Tom Wu retains its [own notice](https://www-cs-students.stanford.edu/~tjw/jsbn/LICENSE). See the [source header for this version](https://unpkg.com/clipper-lib@6.4.2/clipper.js).
- Operators obtain [Adobe Photoshop](https://www.adobe.com/products/photoshop.html) and the [Adobe UXP Developer Tools CLI](https://github.com/adobe-uxp/devtools-cli) separately under the applicable terms. PS Atelier supplies neither product licenses nor development services. Operators also install Node.js, Python, Git and optional MCP clients separately.
- External references in the documentation are provided for reading. External packages, brush libraries and input images remain subject to their respective licenses.

## Locked dependencies

| Package and version page | Version | Use | Upstream declaration |
| --- | --- | --- | --- |
| [@hono/node-server](https://www.npmjs.com/package/@hono/node-server/v/2.1.12) | 2.1.12 | Transitive | MIT |
| [@modelcontextprotocol/sdk](https://www.npmjs.com/package/@modelcontextprotocol/sdk/v/1.32.2) | 1.32.2 | Direct | MIT |
| [accepts](https://www.npmjs.com/package/accepts/v/2.0.0) | 2.0.0 | Transitive | MIT |
| [ag-psd](https://www.npmjs.com/package/ag-psd/v/34.2.6) | 34.2.6 | Direct | MIT |
| [ajv-formats](https://www.npmjs.com/package/ajv-formats/v/3.0.1) | 3.0.1 | Transitive | MIT |
| [ajv](https://www.npmjs.com/package/ajv/v/8.20.0) | 8.20.0 | Transitive | MIT |
| [base64-js](https://www.npmjs.com/package/base64-js/v/1.5.1) | 1.5.1 | Transitive | MIT |
| [body-parser](https://www.npmjs.com/package/body-parser/v/2.4.0) | 2.4.0 | Transitive | MIT |
| [bytes](https://www.npmjs.com/package/bytes/v/3.1.2) | 3.1.2 | Transitive | MIT |
| [call-bind-apply-helpers](https://www.npmjs.com/package/call-bind-apply-helpers/v/1.0.2) | 1.0.2 | Transitive | MIT |
| [call-bound](https://www.npmjs.com/package/call-bound/v/1.0.4) | 1.0.4 | Transitive | MIT |
| [clipper-lib](https://www.npmjs.com/package/clipper-lib/v/6.4.2) | 6.4.2 | Direct | BSL¹ |
| [content-disposition](https://www.npmjs.com/package/content-disposition/v/2.0.1) | 2.0.1 | Transitive | MIT |
| [content-type](https://www.npmjs.com/package/content-type/v/1.0.5) | 1.0.5 | Transitive | MIT |
| [content-type](https://www.npmjs.com/package/content-type/v/2.1.0) | 2.1.0 | Transitive | MIT |
| [cookie-signature](https://www.npmjs.com/package/cookie-signature/v/1.2.2) | 1.2.2 | Transitive | MIT |
| [cookie](https://www.npmjs.com/package/cookie/v/0.7.2) | 0.7.2 | Transitive | MIT |
| [cors](https://www.npmjs.com/package/cors/v/2.8.6) | 2.8.6 | Transitive | MIT |
| [cross-spawn](https://www.npmjs.com/package/cross-spawn/v/7.1.2) | 7.1.2 | Transitive | MIT |
| [debug](https://www.npmjs.com/package/debug/v/4.4.3) | 4.4.3 | Transitive | MIT |
| [depd](https://www.npmjs.com/package/depd/v/2.0.0) | 2.0.0 | Transitive | MIT |
| [dunder-proto](https://www.npmjs.com/package/dunder-proto/v/1.0.1) | 1.0.1 | Transitive | MIT |
| [ee-first](https://www.npmjs.com/package/ee-first/v/1.1.1) | 1.1.1 | Transitive | MIT |
| [encodeurl](https://www.npmjs.com/package/encodeurl/v/2.0.3) | 2.0.3 | Transitive | MIT |
| [es-define-property](https://www.npmjs.com/package/es-define-property/v/1.0.1) | 1.0.1 | Transitive | MIT |
| [es-errors](https://www.npmjs.com/package/es-errors/v/1.3.0) | 1.3.0 | Transitive | MIT |
| [es-object-atoms](https://www.npmjs.com/package/es-object-atoms/v/1.1.2) | 1.1.2 | Transitive | MIT |
| [escape-html](https://www.npmjs.com/package/escape-html/v/1.0.3) | 1.0.3 | Transitive | MIT |
| [etag](https://www.npmjs.com/package/etag/v/1.8.1) | 1.8.1 | Transitive | MIT |
| [eventsource-parser](https://www.npmjs.com/package/eventsource-parser/v/3.1.1) | 3.1.1 | Transitive | MIT |
| [eventsource](https://www.npmjs.com/package/eventsource/v/3.0.7) | 3.0.7 | Transitive | MIT |
| [express-rate-limit](https://www.npmjs.com/package/express-rate-limit/v/8.7.6) | 8.7.6 | Transitive | MIT |
| [express](https://www.npmjs.com/package/express/v/5.3.0) | 5.3.0 | Transitive | MIT |
| [fast-deep-equal](https://www.npmjs.com/package/fast-deep-equal/v/3.1.3) | 3.1.3 | Transitive | MIT |
| [fast-uri](https://www.npmjs.com/package/fast-uri/v/3.1.9) | 3.1.9 | Transitive | BSD-3-Clause |
| [finalhandler](https://www.npmjs.com/package/finalhandler/v/2.1.1) | 2.1.1 | Transitive | MIT |
| [forwarded](https://www.npmjs.com/package/forwarded/v/0.2.0) | 0.2.0 | Transitive | MIT |
| [fresh](https://www.npmjs.com/package/fresh/v/2.0.0) | 2.0.0 | Transitive | MIT |
| [function-bind](https://www.npmjs.com/package/function-bind/v/1.1.2) | 1.1.2 | Transitive | MIT |
| [get-intrinsic](https://www.npmjs.com/package/get-intrinsic/v/1.3.0) | 1.3.0 | Transitive | MIT |
| [get-proto](https://www.npmjs.com/package/get-proto/v/1.0.1) | 1.0.1 | Transitive | MIT |
| [gopd](https://www.npmjs.com/package/gopd/v/1.2.0) | 1.2.0 | Transitive | MIT |
| [has-symbols](https://www.npmjs.com/package/has-symbols/v/1.1.0) | 1.1.0 | Transitive | MIT |
| [hasown](https://www.npmjs.com/package/hasown/v/2.0.4) | 2.0.4 | Transitive | MIT |
| [hono](https://www.npmjs.com/package/hono/v/4.13.27) | 4.13.27 | Transitive | MIT |
| [http-errors](https://www.npmjs.com/package/http-errors/v/2.0.1) | 2.0.1 | Transitive | MIT |
| [iconv-lite](https://www.npmjs.com/package/iconv-lite/v/0.7.3) | 0.7.3 | Transitive | MIT |
| [inherits](https://www.npmjs.com/package/inherits/v/2.0.4) | 2.0.4 | Transitive | ISC |
| [ip-address](https://www.npmjs.com/package/ip-address/v/10.7.7) | 10.7.7 | Transitive | MIT |
| [ipaddr.js](https://www.npmjs.com/package/ipaddr.js/v/1.9.1) | 1.9.1 | Transitive | MIT |
| [is-promise](https://www.npmjs.com/package/is-promise/v/4.0.0) | 4.0.0 | Transitive | MIT |
| [isexe](https://www.npmjs.com/package/isexe/v/2.0.0) | 2.0.0 | Transitive | ISC |
| [jose](https://www.npmjs.com/package/jose/v/6.3.1) | 6.3.1 | Transitive | MIT |
| [json-schema-traverse](https://www.npmjs.com/package/json-schema-traverse/v/1.0.0) | 1.0.0 | Transitive | MIT |
| [json-schema-typed](https://www.npmjs.com/package/json-schema-typed/v/8.0.2) | 8.0.2 | Transitive | BSD-2-Clause |
| [math-intrinsics](https://www.npmjs.com/package/math-intrinsics/v/1.1.0) | 1.1.0 | Transitive | MIT |
| [media-typer](https://www.npmjs.com/package/media-typer/v/1.1.1) | 1.1.1 | Transitive | MIT |
| [merge-descriptors](https://www.npmjs.com/package/merge-descriptors/v/2.0.0) | 2.0.0 | Transitive | MIT |
| [mime-db](https://www.npmjs.com/package/mime-db/v/1.54.0) | 1.54.0 | Transitive | MIT |
| [mime-types](https://www.npmjs.com/package/mime-types/v/3.0.2) | 3.0.2 | Transitive | MIT |
| [ms](https://www.npmjs.com/package/ms/v/2.1.3) | 2.1.3 | Transitive | MIT |
| [negotiator](https://www.npmjs.com/package/negotiator/v/1.1.0) | 1.1.0 | Transitive | MIT |
| [object-assign](https://www.npmjs.com/package/object-assign/v/4.1.1) | 4.1.1 | Transitive | MIT |
| [object-inspect](https://www.npmjs.com/package/object-inspect/v/1.14.0) | 1.14.0 | Transitive | MIT |
| [on-finished](https://www.npmjs.com/package/on-finished/v/2.4.2) | 2.4.2 | Transitive | MIT |
| [once](https://www.npmjs.com/package/once/v/1.4.0) | 1.4.0 | Transitive | ISC |
| [pako](https://www.npmjs.com/package/pako/v/2.1.0) | 2.1.0 | Transitive | (MIT AND Zlib) |
| [parseurl](https://www.npmjs.com/package/parseurl/v/1.3.3) | 1.3.3 | Transitive | MIT |
| [path-key](https://www.npmjs.com/package/path-key/v/3.1.1) | 3.1.1 | Transitive | MIT |
| [path-to-regexp](https://www.npmjs.com/package/path-to-regexp/v/8.4.2) | 8.4.2 | Transitive | MIT |
| [pkce-challenge](https://www.npmjs.com/package/pkce-challenge/v/5.0.2) | 5.0.2 | Transitive | MIT |
| [pngjs](https://www.npmjs.com/package/pngjs/v/7.0.0) | 7.0.0 | Direct | MIT |
| [prettier](https://www.npmjs.com/package/prettier/v/3.10.3) | 3.10.3 | Development | MIT |
| [proxy-addr](https://www.npmjs.com/package/proxy-addr/v/2.0.8) | 2.0.8 | Transitive | MIT |
| [qs](https://www.npmjs.com/package/qs/v/6.17.2) | 6.17.2 | Transitive | BSD-3-Clause |
| [range-parser](https://www.npmjs.com/package/range-parser/v/1.3.0) | 1.3.0 | Transitive | MIT |
| [raw-body](https://www.npmjs.com/package/raw-body/v/3.0.2) | 3.0.2 | Transitive | MIT |
| [require-from-string](https://www.npmjs.com/package/require-from-string/v/2.0.2) | 2.0.2 | Transitive | MIT |
| [router](https://www.npmjs.com/package/router/v/2.3.0) | 2.3.0 | Transitive | MIT |
| [safer-buffer](https://www.npmjs.com/package/safer-buffer/v/2.1.2) | 2.1.2 | Transitive | MIT |
| [send](https://www.npmjs.com/package/send/v/1.2.1) | 1.2.1 | Transitive | MIT |
| [serve-static](https://www.npmjs.com/package/serve-static/v/2.2.1) | 2.2.1 | Transitive | MIT |
| [setprototypeof](https://www.npmjs.com/package/setprototypeof/v/1.2.0) | 1.2.0 | Transitive | ISC |
| [shebang-command](https://www.npmjs.com/package/shebang-command/v/2.0.0) | 2.0.0 | Transitive | MIT |
| [shebang-regex](https://www.npmjs.com/package/shebang-regex/v/3.0.0) | 3.0.0 | Transitive | MIT |
| [side-channel-list](https://www.npmjs.com/package/side-channel-list/v/1.0.1) | 1.0.1 | Transitive | MIT |
| [side-channel-map](https://www.npmjs.com/package/side-channel-map/v/1.0.1) | 1.0.1 | Transitive | MIT |
| [side-channel-weakmap](https://www.npmjs.com/package/side-channel-weakmap/v/1.0.2) | 1.0.2 | Transitive | MIT |
| [side-channel](https://www.npmjs.com/package/side-channel/v/1.1.1) | 1.1.1 | Transitive | MIT |
| [statuses](https://www.npmjs.com/package/statuses/v/2.0.2) | 2.0.2 | Transitive | MIT |
| [toidentifier](https://www.npmjs.com/package/toidentifier/v/1.0.1) | 1.0.1 | Transitive | MIT |
| [tweetnacl](https://www.npmjs.com/package/tweetnacl/v/1.0.3) | 1.0.3 | Direct | Unlicense |
| [type-is](https://www.npmjs.com/package/type-is/v/2.1.0) | 2.1.0 | Transitive | MIT |
| [unpipe](https://www.npmjs.com/package/unpipe/v/1.0.0) | 1.0.0 | Transitive | MIT |
| [vary](https://www.npmjs.com/package/vary/v/1.1.2) | 1.1.2 | Transitive | MIT |
| [which](https://www.npmjs.com/package/which/v/2.0.2) | 2.0.2 | Transitive | ISC |
| [wrappy](https://www.npmjs.com/package/wrappy/v/1.0.2) | 1.0.2 | Transitive | ISC |
| [ws](https://www.npmjs.com/package/ws/v/8.23.2) | 8.23.2 | Direct | MIT |
| [zod-to-json-schema](https://www.npmjs.com/package/zod-to-json-schema/v/3.25.2) | 3.25.2 | Transitive | ISC |
| [zod](https://www.npmjs.com/package/zod/v/4.6.7) | 4.6.7 | Direct | MIT |
