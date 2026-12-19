---
title: 書き出しに必要なツールを確認する
category: release
order: 7
summary: lim doctor で各プラットフォーム向けの書き出しに必要なツールがそろっているかを確認する
---

Windows のインストーラー作成ツール、Android の SDK、Xcode、Steam へアップロードする steamcmd など、書き出し先によって必要なツールが異なります。`lim doctor` を実行すると、この環境にツールがそろっているかを一括で確認し、不足しているものはインストール方法を表示します。

## 確認する

プロジェクトのフォルダで、次のコマンドを実行します。

```bash
lim doctor
```

![lim doctor の出力。共通、デスクトップ版、Mac 版、Windows 版、Android 版、iOS 版、Steam ごとにツールが並ぶ](/shots/h-doctor-all.webp)

| 記号 | 意味 |
|---|---|
| ○ | インストール済み |
| × | このプロジェクトの書き出しに必要だが未インストール |
| △ | 未インストールだが、現在の設定では不要（使用時に必要） |

不足しているツールの下には、`→` に続けてインストール方法が表示されます。最終行に、このプロジェクトの書き出しに必要なツールがすべてそろっているかの判定結果が表示されます。

## 対象を絞る

`--target` に対象を指定すると、その書き出しに必要なツールだけを確認します。複数指定するときはカンマで区切ります。

```bash
lim doctor --target android,ios
```

![lim doctor --target android,ios の出力。Android 版と iOS 版のツールだけが並ぶ](/shots/h-doctor-target.webp)

指定できる値は `mac`、`windows`、`linux`、`android`、`ios`、`steam`、`update` です。

## ツールのパスを指定しているとき

既定以外の場所にツールを配置している場合は、書き出し時と同じ環境変数（`LIMINALIA_STEAMCMD`、`LIMINALIA_BUNDLETOOL` など）を指定して実行すると、そのパスを確認対象にします。
