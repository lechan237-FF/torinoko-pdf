# 開発への参加について

ご協力ありがとうございます。

## 開発環境
- Node.js 20以上、Rust stable（Windowsの場合は MSVC ツールチェーン）、Visual Studio C++ Build Tools
- `npm install` → `npm run fetch-assets` → `npm run app:dev`

## テスト
- `npm run test:unit` — PDF処理ライブラリのテスト。qpdf、tesseract（jpn）、IPAゴシック（`fonts-ipafont-gothic`）、poppler-utils が必要です（Linux/WSL推奨）
- `npm run test:e2e` — ChromiumでのUIテスト（`npx playwright install chromium` が必要）
- `npm run typecheck` — TypeScriptの型チェック

プルリクエストを送る前に、すべてのテストが通ることを確認してください。新しい機能には、テストを追加してください。

## コードの方針
- PDFの処理はローカルだけで行い、ネットワーク通信を追加しないでください（プライバシーポリシーに反するため）。
- 新しい依存パッケージは、許容的なライセンス（MIT/Apache-2.0/BSD/ISC など）のものに限ります。追加する場合は、THIRD_PARTY_LICENSES.md と DEPENDENCY_AUDIT.md を更新してください。GPL・AGPL のコードは受け付けません。
- 他社製品のコード、画像、アイコン、画面デザインを流用しないでください。
- Tauri の権限（capabilities）は、必要最小限に保ってください。
- 画面に表示する文字は日本語で、敬体（です・ます）で書いてください。

## コミットとプルリクエスト
- 1つのプルリクエストでは、1つの目的に絞ってください。
- 不具合を修正する場合は、再現するテストを追加してください。
- 提出されたコードは、プロジェクトのライセンス（MIT）で提供されたものとして扱います。
