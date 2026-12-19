---
title: Go back to earlier content
category: work
order: 6
summary: Compare and restore earlier content from the change history kept on every save
---

You rewrite something, and then find the earlier version was better. That happens a lot. Every time Studio saves a script, it keeps the content from before the save as change history (recent entries in detail, older ones further apart). From there, you can compare and go back to earlier content.

If you've only just made the change, ⌘Z (undo) also works. Use the change history when you want to go back to earlier content after closing Studio or after saving many times.

## Open the change history

As an example, here you rewrite the first two lines, save, and then go back to the original text.

1. Open the script file you want to restore.
2. Click the heading above the script (the file name), and choose "Change history" in the menu that opens.

!["Change history" in the menu on the script heading.](/shots/en/h-history-open.webp)

## Compare and restore

1. In the list on the left, choose the point you want to go back to. The list shows the content from before each save, newest first.
2. On the right, the differences between that point and the current content appear line by line. Red (Removed) lines existed at that point but are gone now, and green (Added) lines were added after it. When you restore, the red lines come back and the green lines go away.
3. Click "Restore this content."

![The change history. Choose a point on the left to see the differences from the current content on the right.](/shots/en/h-history-diff.webp)

The current script is replaced with the content from that point and saved.

![After restoring. The content from before the restore is added to the top of the list.](/shots/en/h-history-restored.webp)

The content from before the restore also stays at the top of the list. To undo the restore, choose that top entry and click "Restore this content" again.

4. Click "Close" to go back to the script.

![The script, back to the original two lines.](/shots/en/h-history-done.webp)

## Good to know

- Change history is kept for each script file. To see the change history of another file, open that file first.
- Up to 50 entries are kept for each file.
- Change history is saved inside the project folder (in the `.liminalia` folder), and it isn't included in the exported game.
