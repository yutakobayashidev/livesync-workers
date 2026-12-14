# 公開の宣言は frontmatter の `visibility` キーで行う

ノートを公開ノートにするには、frontmatter に `visibility: public` と書く。キーが無いノートと `visibility: private` のノートは非公開とする。Obsidian Publish の `publish` と Jekyll の `published` は読まない。

公開範囲は、公開か非公開かの二値で終わらない見込みである。URL を知っている人だけに見せる範囲や、会員だけに見せる範囲を後から足すとき、真偽値のキーでは段階を表せず、二つ目のキーが要る。値を列挙できるキーを最初から一つだけ使えば、宣言の場所が一つのまま増やせる。参考にした garden.ooo も、下書きフラグを廃止して `visibility` だけに一本化している。

`public` と `private` 以外の値（garden.ooo が持つ `garden`、`unlisted`、`protected` を含む）は、対応する機能を実装するまで非公開として扱う。書き間違いも同じ扱いになり、意図しない公開にはならない。

## Considered Options

- **`publish: true` を使う**: Obsidian Publish と同じ書き方で、既存のノートがそのまま使える。しかし段階を足すときに別のキーが要り、二つのキーが矛盾したときの優先順位を決めなければならない。
- **`visibility` と `publish` の両方を受け付ける**: 既存のノートを書き換えずに済む。しかし公開の宣言が二か所に分かれ、ノートを見ても片方だけでは公開かどうかがわからない。

## Consequences

- Obsidian Publish 用に `publish: true` を書いたノートは、`visibility: public` を書き足すまで公開されない。
