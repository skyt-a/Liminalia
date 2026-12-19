---
title: Reuse scenes and effects
category: flow
order: 5
summary: Reuse scenes with calls, and bundle effects into macros
---

Scenes that come up again and again, and effects you always use in the same combination, can be written in one place and reused.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

- To reuse a scene, use call (`@call`) and return (`@return`). When the called scene reaches `@return`, the story goes back to the line after the call.
- To reuse a combination of commands, make a macro (`@define`). You use a macro the same way as a command, and you can pass it parameters.

Here you create a file `common.lim` to hold the things you reuse, call the same scene from the tutorial's two routes, and turn ringing the door bell and pausing for a moment into a macro. For how to create files, see [Split the script into several files](/en/howto/files/).

## Write the scene and macro to reuse

1. In the scene list, use "New file" to create `common`.
2. Write the following in `common.lim`.

```
// Scenes and macros used from every file

@define bell(volume: int = 100, time: duration = 600ms)
@se chime.wav volume=(volume)
@wait (time)
@end

# rules
@chara Shiori normal
Shiori "You can keep books for two weeks. If you need longer, just ask."
@return
```

![common.lim, with the macro bell and the scene rules, which ends with @return.](/shots/en/h-call-define-common.webp)

`# rules` is a scene meant to be called. The `@return` at the end goes back to where it was called from.

Everything from `@define bell(…)` to `@end` is the macro. Inside `( )`, list the parameters as `name: type`, and set a default value with `= value`. The types are `string` (text), `number` (a number), `int` (a whole number), `bool` (true or false), `duration` (a time) and `color` (a color). Pass a parameter to the commands inside in the form `(name)`. For repeating lines inside a macro, wrapping the caller's text, or returning a value, see [Repeat, wrap and return values with macros](/en/howto/macro-control/).

## Call the scene

1. In the scene list, open `start.lim`, and add `@call common#rules` after Shiori's line "The star atlas? …" in `# stars`. As you type `@` and the file or label name, suggestions appear.
2. Add the same `@call common#rules` line after Shiori's line "Fairy tales..." in `# tales`.

The jump target of `@call` is written the same way as for `@jump` (`#label`, `file` or `file#label`). On both routes, Shiori explains the rules, and then the story returns to the rest of that route.

![The dialogue of the called scene.](/shots/en/h-call-define-game.webp)

## Use the macro

To use a macro from another file, write `@use file` near the top of the file.

1. Add an `@use common` line before `# start` in `start.lim`.
2. In the ending (`# ending`), replace the `@se chime.wav` line with `@bell volume=60`.

![The line under # ending changed to @bell volume=60.](/shots/en/h-call-define-macro.webp)

`volume` and `time` have default values, so you can leave them out. `@bell` alone rings at volume 100 and waits 0.6 seconds, and `@bell volume=60 time=1s` rings more softly and waits 1 second.

![After the bell rings, the story has moved on to the last page of the ending.](/shots/en/h-call-define-game2.webp)

## In code

```
// common.lim
@define bell(volume: int = 100, time: duration = 600ms)
@se chime.wav volume=(volume)
@wait (time)
@end

# rules
@chara Shiori normal
Shiori "You can keep books for two weeks. If you need longer, just ask."
@return
```

```
// start.lim
@use common

# stars
@set game.book = "star atlas"
@chara Shiori surprised
Shiori "The star atlas? I hear the sky will be clear tonight."
@call common#rules
@jump #ending

…

# ending
@bell volume=60
The chime rang to send everyone home.
```
