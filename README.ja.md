# rNotepad

[简体中文](README.md) | [English](README.en.md) | 日本語

Rust + WebView2 で作られた軽量な Windows デスクトップ用テキスト / Markdown / HTML エディターです。単一の `rNotepad.exe` として配布され、インストールは不要です。

![rNotepad メイン画面：Markdown 閲覧ビューとアウトライン](docs/screenshots/ja/main.png)

## 機能

### テキストと Markdown
- タブ：新規作成、閉じる、中クリックで閉じる、タブの右クリックメニュー、`Ctrl+Tab` で切り替え
- Markdown の 3 つのモード：
  - 閲覧ビュー（既定。GFM レンダリング：見出し、リスト、タスクリスト、表、引用、コードブロック、リンク、画像）
  - インライン編集（`F2`）：ブロックをクリックしてその場で編集
  - 分割編集（`F3`）：左にソース、右にライブプレビュー。分割バーはドラッグ可能
- アウトラインサイドバー：見出しから自動生成、クリックで移動
- プレーンテキスト編集：行番号、現在行の強調表示、折り返し、Tab キーの動作（タブ文字 / 2・4・8 スペース）、スマートコピー、ズーム（50%–300%）、右から左への表示順
- 検索 / 置換：大文字と小文字を区別、単語単位、正規表現。閲覧ビューでも検索可能
- 行へ移動（`Ctrl+G`）
- 差分プレビュー（`Alt+D`）：現在の内容と最後に保存した内容を比較
- エンコードと改行コード：UTF-8 / UTF-8 BOM / UTF-16 LE / UTF-16 BE / GBK / GB18030 / Big5 / Shift JIS / EUC-KR / Windows-1252、CRLF / LF / CR。開くときにエンコードを自動判別
- 最近開いたファイル、任意で「開いていたファイルを記憶」によるセッション復元
- ファイルをウィンドウにドロップして開く、コマンドライン引数でファイルパスを渡して開く
- バイナリファイル（`.exe` / `.dll` / `.png` / `.lnk` など）：Sublime Text と同様の 16 進ビューで開き、編集・保存も可能（1 行 16 バイト・2 バイト区切り、行番号付き。ステータスバーに「バイナリ」と表示）。256 KB 以下は 16 進テキストとして直接編集（バイトの挿入・削除、検索・置換）し、保存時に検証してバイト列に書き戻す。それより大きいファイルはページ単位で読み込み末尾までスクロール可能で、バイト内の任意のニブルをクリックしてカーソルを置き 16 進数を入力して上書き、マウスドラッグでバイト選択（Shift+クリック / Shift+矢印キーで拡張、ダブルクリックで 1 バイト、Ctrl+A で全選択、Ctrl+C で選択範囲をコピー・最大 4 MB）、元に戻す・やり直し・16 進数の貼り付け・Ctrl+H による同長置換（1 件 / すべて置換、置換内容の桁数は検索語と一致が必要、一括元に戻す対応）・検索・行へ移動・ズーム・名前を付けて保存に対応。ステータスバーのエンコードメニューの「別のエンコードで開き直す」で強制的にテキストとして開ける
- 超大型テキストファイル（16 MB 超）：必要な範囲だけをページ読み込みする読み取り専用プレビュー（200 文字で折り返し、行番号付き）。200 MB 超の 1 行ファイルもすぐに開けます。検索（F3 / Shift+F3 で循環、最大 50,000 件）、行へ移動（表示行番号）、現在行 / 選択テキストのコピー、ズーム、右クリックメニュー、別エンコードで開き直し、セッション復元に対応。読み取り専用で元ファイルは変更しません

![分割編集：左にソース、右にライブプレビュー](docs/screenshots/ja/split.png)

### シンタックスハイライト
- 拡張子から言語を自動判別：JS / TS、Python、Rust、C / H / C++、Java、SQL、PowerShell、BAT / CMD、HTML / XML、CSS、JSON、YAML、TOML、INI / CFG / CONF、CSV、LOG
- 分割表示のソース（Markdown / HTML）と HTML ソース編集も色分け
- ダーク / ライトテーマ各々の配色。設定 → エディター → 「シンタックスハイライト」でオン / オフ（既定はオン）
- 大きなファイルは表示領域のみをウィンドウ描画してハイライト。数 MB・10 万行級のファイルでも滑らかに色分け・編集できます

![シンタックスハイライト：JavaScript コード](docs/screenshots/ja/highlight.png)

### HTML プレビュー
- `.html` / `.htm` は既定でプレビュー表示
- `F2` でソース編集、`F3` で分割（ソース + ライブプレビュー）、`Esc` で終了
- 相対パスの CSS / JS / 画像 / フォントを読み込み可能（組み込みの読み取り専用ローカルプロトコル。現在の HTML ファイルがあるフォルダー内のみアクセス可）
- アウトライン：ページ内の h1–h6 を抽出
- 設定 → ファイル → HTML プレビュー → 「スクリプトを実行」：オフにするとプレビューはサンドボックス内で動作し、ページ内スクリプトを実行しません（既定はオン）

![HTML プレビュー](docs/screenshots/ja/html.png)

### ウィンドウと外観
- 枠なしウィンドウに自前のタイトルバー、四辺をドラッグしてサイズ変更可能
- すりガラス風（背景ぼかし）の半透明ウィンドウ。不透明度スライダーは 30%–100%、100% で完全不透明に戻る
- テーマ：ダーク / ライト / システムに従う。アクセントカラーは変更可能
- UI フォントとフォントサイズ（10–24）
- 表示言語：简体中文 / English / 日本語（設定 → 一般 → 言語、切り替えは即時反映）
- ウィンドウの位置とサイズを記憶（既定）/ 画面中央に表示、「常に最前面」、全画面表示（`F11`）

| 設定 | すりガラス風の半透明（ライトテーマ） |
| --- | --- |
| ![設定](docs/screenshots/ja/settings.png) | ![半透明](docs/screenshots/ja/acrylic.png) |

### ファイル関連付けとファイル種類アイコン
- 28 の拡張子、それぞれに専用の ProgID（`rNotepad.<拡張子>`）と専用アイコン
- 25 のファイル種類アイコン（紫の書類アウトライン + 青い種類文字）。exe に埋め込まれ、関連付けの適用時に `%APPDATA%\rNotepad\icons` へ書き出されます
- ペアの拡張子は同じアイコンを共有：`.md` / `.markdown`（MD）、`.yaml` / `.yml`（YAML）、`.html` / `.htm`（HTML）
- 設定 → ファイル関連付け：拡張子を選んで「関連付けを適用」を押すと、現在のユーザーの関連付けがすぐに書き込まれ、管理者権限でシステム全体の関連付けも要求されます。Windows の既定アプリ（UserChoice）と「新しいアプリを確認済み」の記録も書き込むため、ファイルをダブルクリックすると直接 rNotepad で開きます
- 設定とウィンドウの状態は `%APPDATA%\rNotepad\store.json` に保存されます

![rNotepad ファイル種類アイコン](docs/icons.png)

## キーボードショートカット

| ショートカット | 動作 |
| --- | --- |
| `Ctrl+N` / `Ctrl+T` | 新しいタブ |
| `Ctrl+O` | ファイルを開く |
| `Ctrl+S` / `Ctrl+Shift+S` | 保存 / 名前を付けて保存 |
| `Ctrl+W` | タブを閉じる |
| `Ctrl+Tab` | 次のタブ（`Shift` で前のタブ） |
| `Ctrl+1…9` | N 番目のタブへ切り替え |
| `Ctrl+F` / `Ctrl+H` | 検索 / 置換 |
| `F3` / `Shift+F3` | 次の / 前の一致（Markdown・HTML タブでは分割の切り替え） |
| `Ctrl+G` | 行へ移動 |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | 拡大 / 縮小 / ズームをリセット |
| `Ctrl+L` / `Ctrl+R` | 左から右 / 右から左への表示順（プレーンテキスト） |
| `F2` | Markdown インライン編集 / HTML ソース編集 |
| `F3` | Markdown / HTML 分割編集 |
| `Esc` | 編集モードを終了 / 検索バーを閉じる / メニューを閉じる |
| `Alt+P` | プレビューの切り替え（Markdown / HTML） |
| `Alt+D` | 差分プレビュー |
| `Alt+R` | 置換（検索バー表示中） |
| `Ctrl+Alt+Enter` | すべて置換 |
| `F11` | 全画面表示 |

## ダウンロードとビルド

動作環境：Windows 10（1809 以降）/ Windows 11 x64、WebView2 Runtime、Rust ツールチェーン（edition 2024、Rust 1.85 以降）。

```powershell
# デバッグビルド
cargo build

# リリースビルド（出力：target\release\rNotepad.exe）
cargo build --release

# ユニットテスト
cargo test --bin rNotepad
```

リリース時は `target\release\rNotepad.exe` を `dist\rNotepad.exe` にコピーします（単一ファイル、ファイル名にバージョンは付けません）。

## データの保存場所

| 内容 | 場所 |
| --- | --- |
| 設定 / ウィンドウの状態 / セッション | `%APPDATA%\rNotepad\store.json` |
| WebView2 のユーザーデータ | `%LOCALAPPDATA%\rNotepad\WebView2` |
| ファイル関連付けのアイコン | `%APPDATA%\rNotepad\icons` |

実行ファイルと同じフォルダーに余分なファイルは作成されません。

## プロジェクト構成

```
src/main.rs      メインプログラム：ウィンドウ、WebView2、IPC、ファイル入出力、エンコード、HTML プレビュープロトコル、ファイル関連付け
build.rs         assets/rnotepad.ico を .res に変換し、アイコンとバージョンリソースを注入（rc.exe 不要）
ui/index.html    ページの骨組み（CSS / JS / 設定スナップショット / バージョンはビルド時に埋め込み）
ui/style.css     スタイル（テーマ変数、すりガラス、レイアウト）
ui/markdown.js   自己完結型の GFM Markdown レンダラー
ui/highlight.js  シンタックスハイライト（自己完結型トークナイザー、依存なし）
ui/i18n.js       UI 翻訳辞書（English / 日本語）
ui/app/*.js      フロントエンドモジュール（基礎・タブ・HEX・大テキスト・強調表示・Markdown・検索・メニュー・設定・更新/セッション・イベントをビルド時に結合）
assets/          アイコンリソース（メインアイコン rnotepad.ico、25 個のファイル種類アイコン ext_*.ico、48×48 RGBA ウィンドウアイコン）
dist/            リリース出力フォルダー（バージョン管理対象外）
CHANGELOG.md     変更履歴
```

## 実装メモ

- フロントエンドの資産は `include_str!` で実行ファイルに埋め込みます。ページと Rust は IPC（`window.ipc.postMessage`）で通信し、設定とウィンドウの状態は Rust が `store.json` に保存します。
- HTML プレビューは wry のカスタムプロトコル `rnp://`（ページ内では `http://rnp.localhost/p/<パス>` にマッピング）を使用します。要求パスは正規化したうえで、登録済みの HTML ファイルがあるフォルダー内でなければ 403 を返します。
- すりガラス：透明ウィンドウ + `SetWindowCompositionAttribute`（`ACCENT_ENABLE_BLURBEHIND`）+ CSS の半透明サーフェス変数。不透明度 100% のときは accent を無効化し、不透明な配色に戻します。
- ファイル関連付け：まず現在のユーザーの関連付け（`HKCU\Software\Classes` と `UserChoice` 既定アプリキー）を書き込み、次に `--assoc-apply` の昇格モードで `HKLM\Software\Classes` にシステム全体の関連付けを書き込みます。
- ファイル種類アイコン：25 個の `ext_*.ico`（16–256 の 10 サイズ）を `include_bytes!` で埋め込み、起動時または関連付けの適用時に `%APPDATA%\rNotepad\icons` へ書き出します。各拡張子の ProgID の `DefaultIcon` が対応するアイコンを指します。

## 更新履歴

[CHANGELOG.md](CHANGELOG.md) を参照してください。

## クレジット

- [Notepads](https://github.com/0x7c13/Notepads)：基本機能と操作感の参考
- mdview：Markdown の閲覧・編集の操作感の参考
- [Lucide](https://lucide.dev/)：UI アイコン
- [Tabler Icons](https://tabler.io/icons)：ファイル種類アイコンのテンプレート（file-type-txt）
- [Fredoka](https://fonts.google.com/specimen/Fredoka)：ファイル種類アイコンの文字フォント（SIL Open Font License）
