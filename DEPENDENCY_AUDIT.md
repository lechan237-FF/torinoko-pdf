# 依存関係の監査記録

作成日: 2026-12-15
対象: Torinoko PDF 0.1.0

## 1. 方針

- 採用するのは、MIT、Apache-2.0、BSD、ISC、0BSD、Zlib、OFL、CC0 など、許容的（パーミッシブ）なライセンスに限ります。
- GPL、AGPL、SSPL は採用しません。MPL-2.0 は、Rustの間接依存に含まれる場合だけ許容します（ファイル単位のコピーレフトで、改変しない限り追加の義務が生じないため）。
- ライセンスが不明なパッケージは採用しません。ビルド時に `scripts/gen-licenses.mjs` がライセンス不明のパッケージを見つけた場合は、ビルドを失敗させます。
- 外部からダウンロードする素材（qpdf、OCR言語データ、フォント）は、SHA-256で検証します。初回のダウンロード時にハッシュ値を `scripts/asset-hashes.json` に記録するので、メンテナーが確認してコミットしてください。

## 2. 確認結果

### 2.1 確認済み（この環境でパッケージを実際に確認）

`scripts/gen-licenses.mjs` を実行し、実際のパッケージから次の21件を確認しました。いずれも許容的なライセンスです。

```
@pdf-lib/standard-fonts@1.0.0  MIT          lie@3.3.0               MIT
@pdf-lib/upng@1.0.1            MIT          pako@1.0.11             (MIT AND Zlib)
core-util-is@1.0.3             MIT          pdf-lib@1.17.1          MIT
immediate@3.0.6                MIT          pdfjs-dist@6.2.108      Apache-2.0
inherits@2.0.4                 ISC          process-nextick-args@2.0.1 MIT
isarray@1.0.0                  MIT ※1       react@19.2.8            MIT
jszip@3.10.1   (MIT OR GPL-3.0-or-later) ※2 react-dom@19.2.8        MIT
readable-stream@2.3.8          MIT          safe-buffer@5.1.2       MIT
scheduler@0.27.0               MIT          setimmediate@1.0.5      MIT
string_decoder@1.1.1           MIT          tslib@1.14.1            0BSD
util-deprecate@1.0.2           MIT
```
※1 LICENSEファイルはなく、package.json の表記で確認しました。
※2 デュアルライセンスのうち、MITを選択しています。

pdfjs-dist に含まれるWebAssembly部品のライセンスファイルも確認しました: PDFium由来のJBIG2（BSD系）、OpenJPEG（BSD-2-Clause）、qcms（MIT）、ICCプロファイル（CC0）。

### 2.2 未確認（このビルド環境では入手できず、確認していない）

この開発環境ではネットワークが使えなかったため、次のパッケージは実物を確認していません。**最初に `npm install` と `npm run build` を実行したときに生成される `dist/licenses/npm-licenses.json` で確認が必要です。**

- @tauri-apps/api、@tauri-apps/plugin-dialog（Apache-2.0 または MIT とみられます）
- tesseract.js 5.1.1、tesseract.js-core 5.1.1 と、その依存パッケージ（Apache-2.0 または MIT とみられます）
- Rustの全クレート（`cargo about` で一覧を生成し、`src-tauri/about.toml` の許可リストにないライセンスが見つかった場合はエラーになります）
- qpdf 11.9.1 の配布ZIPに含まれるDLLとライセンスファイル
- フォント、OCR言語データ

## 3. 脆弱性の確認

| 対象 | 方法 | 結果 |
| --- | --- | --- |
| npm | `npm audit --omit=dev`（GitHub Actionsで実行。重大度high以上で失敗させる設定） | **未実施**（この環境ではネットワークが使えないため） |
| Rust | `cargo audit`（GitHub Actionsで実行） | **未実施** |
| pdf.js | PDF.js 6.2.108 を採用。PDF内のJavaScriptは実行しない設定（scriptingなし、quickjsは同梱しない） | 設定で対応 |
| 過去の既知の脆弱性 | PDF.jsの CVE-2024-4367（フォント処理で任意のJavaScriptが実行される問題）は、4.2.67以降で修正済みです。本ソフトはそれより新しい版を使っています | 公開情報に基づく確認 |

## 4. 実行時の権限

- Tauri の権限設定（`src-tauri/capabilities/default.json`）で許可しているのは、`core:default`、`core:window:allow-destroy`、`dialog:allow-open`、`dialog:allow-save` だけです。shell、http、fs など、より広い権限を持つプラグインは使っていません。
- ネイティブ側の処理は、アプリが独自に定義したコマンド（ファイルの読み書き、設定、検索、qpdfの呼び出し）に限られます。
- CSP（コンテンツセキュリティポリシー）で、外部への通信、外部スクリプトの読み込み、フレームの埋め込みを禁止しています。

## 5. 今後の運用

- 依存パッケージを更新するときは、`npm run licenses` と `cargo about` を実行して差分を確認してください。
- `package-lock.json` と `Cargo.lock` は、最初のビルドで生成された時点でコミットしてください（どの環境でも同じ版をインストールするため）。
