---
title: Make an archive
category: system
order: 9
summary: Collect descriptions of characters, terms and items in an archive, and have its entries and sections open bit by bit as the story progresses
---

Character profiles and explanations of terms can be collected in an archive (`data/archive.json`). The archive appears in the game's menu and in Extras, and its entries open as the story progresses. You can also split an entry's text into sections and open them a little at a time.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

## Make the archive file

1. Click "Plugins" at the top of the screen, and choose "Archive" under "Data" on the left.
2. If the file doesn't exist yet, click "Create."

![The Plugins screen, with "Archive" under "Data" and the "Create" button.](/shots/en/h-archive-create.webp)

3. Enter the archive's name in "Screen title" ("Library Records" here).
4. Add categories such as people and books with "＋ Add" under "Categories," and enter "Id" and "Label."
5. Add entries with "＋ Add" under "Entries," and enter "Id" (the name used from the scenario), "Category," "Title" (the name shown in the archive), "Reading," "Image" and the sections of text.

![The archive form. People and Books under Categories, and Shiori and two books under Entries, with Shiori's entry open.](/shots/en/h-archive-form.webp)

What you enter is saved automatically after a short wait.

A category's "Layout" can be a timeline (entries ordered by their "Timeline date" and "Timeline order"), a relations chart (entries placed at their "X" and "Y," with "Relations" drawn as lines) or a map (entries placed on the category's "Map image").

## Conditions for opening entries

If you write a condition expression (`if`) on an entry, the entry opens when the expression becomes true. Here, the entry for the borrowed book has a condition like `game.book == "book of fairy tales"`. The conditions are checked each time a page is shown, and newly opened entries are announced at the edge of the screen.

Entries without a condition open when the game reaches `@archive-unlock` in the script (here, `@archive-unlock shiori` placed after the line where Shiori gives her name, to open Shiori's entry). As you type `@`, suggestions appear, and clicking the tag on the right of the line opens its parameters on the right.

Sections can have conditions too. Sections without a condition open together with the entry, and sections with a condition open when it becomes true. A `locked` section opens when you set the section's name in `section` of `@archive-unlock`.

## Open the archive in the game

The archive opens from "Library Records" (the name you entered in "Screen title") in the game's menu. To open it from the script, write `@archive` (or pass an entry name, such as `@archive shiori`, or set `id` in the panel on the right to open that entry directly).

![The archive screen in the game, with People and Books tabs, and the text of Shiori's entry with its "Favorite book" section.](/shots/en/h-archive-game.webp)

Entries not read yet are marked "New." During play, it shows the entries opened in that playthrough, and from Extras, it shows the entries opened in any save.

## Edit plugin data with a form too

Besides the archive and investigation, "Data" on the "Plugins" screen also lists forms for data whose shape a project plugin declares. You choose assets from a list, and reorder lists with ↑ and ↓. When you rename a scene, asset or variable in Studio, the names in data with a declared shape are rewritten too. How to declare the shape is described in "Project data shapes" in [Writing plugins](/en/docs/plugins/).

## In code

```
@archive-unlock shiori
@archive shiori
```

```json
{
  "title": "Library Records",
  "categories": [{ "id": "people", "label": "People" }, { "id": "books", "label": "Books", "sort": "reading" }],
  "entries": [
    {
      "id": "shiori", "category": "people", "title": "Shiori", "reading": "shiori",
      "sections": [
        { "text": "She helps keep the books in order in the library after school." },
        { "id": "tales", "title": "Favorite book", "text": "She seems to have read fairy tales all the time when she was little.", "if": "game.book == \"book of fairy tales\"" }
      ]
    }
  ]
}
```

For details, see [@archive](/en/reference/archive/) and [@archive-unlock](/en/reference/archive-unlock/).
