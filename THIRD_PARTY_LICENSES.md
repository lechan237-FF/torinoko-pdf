# サードパーティのライセンス

Torinoko PDF 本体は MIT License で配布しています。配布物には、以下のサードパーティ製のソフトウェア・データ・フォントが含まれます。
各ライセンスの全文は、配布物の次の場所に同梱しています。

- `licenses/npm-third-party.txt`: JavaScriptの依存パッケージ（ビルド時に `scripts/gen-licenses.mjs` で依存関係をたどって自動生成）
- `licenses/rust-licenses.html`: Rustのクレート（ビルド時に `cargo about` で生成）
- `qpdf/licenses/`: qpdf
- `licenses/OFL-*.txt`: フォント
- `licenses/tessdata-LICENSE.txt`: OCR言語データ

状態の凡例: **確認済み** = この環境で、パッケージ内のライセンス表記を実際に確認した ／ **未確認** = 公開情報に基づく記載で、パッケージそのものはまだ確認していない（初回ビルド時に生成されるライセンス一覧で確認が必要）

## アプリに組み込まれるもの

| 名前 | バージョン | ライセンス | 用途 | 状態 |
| --- | --- | --- | --- | --- |
| PDF.js (pdfjs-dist) | 6.2.108 | Apache-2.0 | 表示・文字抽出・検索 | 確認済み |
| ├ PDFium JBIG2 デコーダー (wasm) | 同梱 | BSD-3-Clause相当（PDFium）＋ Apache-2.0 | JBIG2画像の表示 | 確認済み（同梱のLICENSEファイル） |
| ├ OpenJPEG (wasm) | 同梱 | BSD-2-Clause | JPEG2000画像の表示 | 確認済み |
| ├ qcms (wasm) | 同梱 | MIT | カラーマネジメント | 確認済み |
| └ ICCプロファイル | 同梱 | CC0-1.0 | 色変換 | 確認済み |
| pdf-lib | 1.17.1 | MIT | PDFの編集 | 確認済み |
| @pdf-lib/standard-fonts, @pdf-lib/upng | 1.0.0 / 1.0.1 | MIT | 標準フォントのメトリクス、PNG | 確認済み |
| pako | 1.0.11 | MIT AND Zlib | 圧縮 | 確認済み |
| tslib | 1.14.1 | 0BSD | 実行時ヘルパー | 確認済み |
| JSZip | 3.10.1 | MIT または GPL-3.0-or-later（**MITを選択**） | docx/xlsxの読み込み、ZIP展開 | 確認済み |
| lie, immediate, setimmediate, readable-stream, core-util-is, inherits, isarray, process-nextick-args, safe-buffer, string_decoder, util-deprecate | – | MIT / ISC | JSZipの依存パッケージ | 確認済み（isarrayにはLICENSEファイルがないため、package.jsonの表記で確認） |
| React / React DOM / scheduler | 19.2.x / 0.27 | MIT | 画面 | 確認済み |
| @tauri-apps/api, @tauri-apps/plugin-dialog | 2.x | Apache-2.0 または MIT | ネイティブ連携 | 未確認 |
| Tesseract.js, tesseract.js-core | 5.1.1 | Apache-2.0 | OCR | 未確認 |
| Tesseract.jsの依存パッケージ（bmp-js, idb-keyval, is-url, regenerator-runtime, wasm-feature-detect, zlibjs など） | – | MIT / Apache-2.0（と見込まれる） | OCR | 未確認 |
| Tauri（tauri, tauri-runtime-wry, wry, tao など）と、その依存クレート | 2.x | 主に Apache-2.0 または MIT | デスクトップ側の実行基盤 | 未確認（`cargo about` で生成） |
| tauri-plugin-dialog | 2.x | Apache-2.0 または MIT | ファイル選択ダイアログ | 未確認 |
| serde, serde_json | 1.x | MIT または Apache-2.0 | 設定データの処理 | 未確認 |

## 同梱する外部の実行ファイル・データ

| 名前 | バージョン | ライセンス | 入手元 | 状態 |
| --- | --- | --- | --- | --- |
| qpdf（Windows版、MSVCビルド） | 11.9.1 | Apache-2.0 | github.com/qpdf/qpdf のリリース | 未確認（配布ZIPに含まれるライセンスファイルを `qpdf/licenses/` にコピーする処理を実装済み） |
| qpdfに同梱のDLL（zlib、libjpegなど） | 配布物に含まれるもの | zlib / IJG など | 同上 | **未確認**（実際のZIPの中身を確認する必要があります） |
| Tesseract 言語データ tessdata_fast（jpn, eng） | 4.1.0 | Apache-2.0 | github.com/tesseract-ocr/tessdata_fast | 未確認 |
| BIZ UDPゴシック / BIZ UDP明朝（Regular） | Google Fontsで配布中の版 | SIL Open Font License 1.1 | github.com/google/fonts | 未確認（OFLの全文を同梱） |

## 注意

- **SIL OFL 1.1**: フォントを単独で販売することはできません。フォントの名前を変えずに改変して配布することもできません。本ソフトは、フォントを改変せずに同梱しています。PDFへのサブセット埋め込みは、OFLで認められた利用方法です。
- **Windowsにインストールされているフォント**（游ゴシックなど）は、本ソフトに**同梱しません**。ユーザーのPCにあるフォントを読み込み、フォントに設定された埋め込み許可（OS/2 fsType）に従って、PDFへサブセット埋め込みするだけです。埋め込みが禁止されたフォントは使えないようにしています。
- **GPL・AGPL** のライセンスのコードは使用していません（MuPDF〔AGPL〕、Ghostscript〔AGPL〕、Poppler〔GPL〕は意図的に採用していません）。JSZipはMITとGPLの選択式で、MITを選んでいます。
- PDF.jsのパッケージに含まれる `quickjs-eval`（PDF内のJavaScriptを実行するための部品）は、配布物にコピーしていません。
