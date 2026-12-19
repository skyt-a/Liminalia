---
title: Text counts and spelling
order: 6
summary: Character counts and breakdowns, character goals and progress, and unifying spelling variants
---

On the "Check" screen, the character counts and spelling variants of the script appear below the list of problems. They are recounted when you open the Check screen and on every syntax check.

![The "Characters," "Progress," "Voice" and "Spelling variants" cards on the Check screen, and the tabs of the breakdown table.](/shots/en/s-stats.webp)

## Character counts

The cards show the character counts of dialogue, narration and choices, and the number of dialogue lines with voices. In the table below them, you can see the breakdown by "Files," "Scenes" and "Speakers."

- Click a column heading to sort by that column.
- Click a row of the table to go to that script.
- "Export CSV" saves the current table as a CSV file.

## Progress

The "Progress" card next to the character count cards shows the characters written today, the characters per day over the last 14 days, and the estimated play time.

- Set a goal for the number of characters with "Set a goal" to see the share reached. Click the share to change the goal; leave it empty to remove the goal.
- The estimated play time is a rough figure, calculated as if read at a constant speed.

The goal and the daily counts are used only inside Studio and aren't included in the game.

## Spelling variants

Candidate spelling variants, such as "Kanji and kana," "Okurigana," "Full and half width" and "Character names," are listed in groups. Click a place where one appears to go to that line. Kanji and kana are the Japanese writing systems, and okurigana are the kana endings written after kanji, so most of these candidates come from Japanese text.

| Button | What it does |
|---|---|
| Unify | Changes all of them to the more common spelling. Replace in all files opens so you can check the changes before replacing |
| Exclude | Stops showing that group as a spelling variant |

Excluded groups are gathered under "Excluded groups N," and "Restore" cancels the exclusion. Words with alternative spellings in the glossary also appear as candidates.

## Punctuation

Doubled punctuation, spaces after ！ and ？, and single `…` and `―` (Japanese punctuation conventions) appear in the check list. Suggested fixes can be applied with a single button ([Flowchart and check](/en/guide/flow-check/)). To turn off checks that don't fit your project's writing rules, use `check.punctuation` in `liminalia.json`.
