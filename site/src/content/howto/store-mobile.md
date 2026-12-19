---
title: スマホのストアに出す
category: release
order: 4
summary: Google Play 向けの .aab と App Store 向けの Archive を作り、実績を Game Center と Google Play Games に送る
---

スマホ版をストアに公開するときは、Google Play に Android App Bundle（.aab）、App Store に Xcode の Archive から書き出した .ipa をアップロードします。どちらもコマンドで作成し、事前の署名設定と実績の対応付けは Studio の「プロジェクト設定」で設定します。

書き出しに必要なツールがそろっているかは、先に[書き出しに要るツールを確認する](/howto/doctor/)の `lim doctor --target android,ios` で確認しておきます。

## 署名とビルド番号を決める

1. 画面左上のプロジェクトボタンをクリックし、右上の「書き出し」を選びます。
2. 「スマホ版」までスクロールします。

![プロジェクト設定の「モバイルアプリ設定（iOS、Android）」。ビルド番号、iOS の開発チーム ID、Android のキーストアなどの設定項目](/shots/h-store-mobile-settings.webp)

| 項目 | 内容 |
|---|---|
| ビルド番号 | ストアにアップロードするたびに 1 つずつ増やす番号 |
| iOS の開発チーム ID | Apple Developer Program のチーム ID（空ならキーチェーンの証明書から検索） |
| Android のキーストア、キーのエイリアス | Google Play の「アップロード鍵」に使う署名鍵（プロジェクトフォルダの外に配置） |
| キーストアのパスワードの環境変数 | パスワードを格納した環境変数名（パスワード自体は書かない） |

Android の鍵は、次のコマンドで作成できます。

```bash
keytool -genkeypair -v -keystore upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
```

## Google Play に出す（.aab）

```bash
LIMINALIA_ANDROID_STORE_PASSWORD=… lim build android --aab
```

APK と同じ場所に `.aab` が生成されます。Google Play Console でアプリを作成し、内部テストトラックにこの `.aab` をアップロードします。作成には bundletool が必要です（`brew install bundletool`）。

## App Store に出す（Archive）

```bash
lim build ios --archive
```

Xcode の Archive を作成し、App Store 向けの `export/App.ipa` を書き出します。Transporter（Mac App Store で配布されている Apple 公式アプリ）からアップロードします。App Store Connect の API キーを環境変数に設定していれば、`--upload` で TestFlight までアップロードできます。

| オプション | 内容 |
|---|---|
| `--export ad-hoc` | 登録済み端末に配布する形式で書き出す |
| `--upload` | ローカルに書き出さず App Store Connect へアップロードする |

App Store と ad-hoc は、Apple Developer Program（有料）に登録したチームでないと書き出せません。

## 実績を Game Center と Google Play Games に送る

ゲームの実績（[実績を付ける](/howto/achievements/)）を、iOS 版は Game Center、Android 版は Google Play Games の実績にも送信できます。

1. 「プロジェクト設定」の「書き出し」にある「モバイルの実績連携」までスクロールします。
2. 「iOS の実績（Game Center）を使う」「Android の実績（Google Play Games）を使う」にチェックを入れます。
3. 実績名ごとにストア側の実績 ID を入力します。

![スマホの実績。実績の名前と Game Center の ID、Google Play Games の ID の組](/shots/h-store-mobile-achievements.webp)

進捗を数える実績は、Game Center には達成率、Google Play Games には段階数で送信します。Play Console では段階的な実績として登録し、段階数をゲーム側の目標値と合わせてください。オフライン時やサインイン前に解除した実績は、サインイン後に送信されます。

ストア側での実績登録と Play Games ライブラリの準備は手動で進めます。詳しくは配布の資料をご覧ください。
