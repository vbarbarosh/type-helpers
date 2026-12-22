# Changelog

What changes for those who upgrade. Versions before 0.3.0 are not listed.

## Unreleased

- `make`: a boolean or a number keeps its type as the discriminator of a
  `union`: `{ok: false}` gives `false`, not the text `'false'`.
- `make`: a type written under `before`, `after`, `nullable` or `optional` in
  the object shorthand throws an error. Since 0.4.0 such a property was
  missing from the output, and nothing said so. It needs the explicit form,
  `{type: 'obj', props: {...}}`.
- `make`: an `array` shorter than its `min` is padded with the default of its
  type. It was padded with `null` where the type lets `null` through:
  `{type: 'any', default: 'auto'}`, an `enum` that allows it, a function.
  Without `of` it is padded with `undefined`, as a `tuple` is.
- `make`: a registered type written as `{type: ['str'], w: 'int'}` takes what
  an expression adds to it, a `transform` for example; it became one more
  property. The output of this form keeps the order of the schema.
- `make`: a fraction in `min` or `max` of an `int` is rounded into the range,
  as `safe_int` does it: `min: 1.5` no longer lets 1 through. A range with no
  integer in it, 0.2 to 0.8, throws an error.
- `make`: the `transform` of an `enum` is called with the input alone. It also
  got the whole expression, which `transform: safe_int` took for its
  `empty_value`.
- `make`: a type reached through a long chain of names ends with the error
  `Type recursion too deep` when it is nested too deep; the stack overflowed
  before that. A chain that comes back to itself is reported for `null` too.
- `make`: a short array takes about a quarter of the time. A tree can be 128
  levels deep, one more than before, and arrays in arrays 256, two more.
- `make`: calls that a time limit of Node's `vm` ended no longer count for the
  depth of later ones. After some fifty of them every nested input was refused.
- `make`: a parameter that is `undefined` counts as not given. Written next to
  the name of a registered type it took away what that type had:
  `{type: 'size', max: undefined}` had no `max`. An `enum` with
  `default: undefined` gives its first option.
- `make`: three wrong expressions throw an error instead of meaning something
  else: `type: ['str', 'int']` (the second was dropped), `props` that is not an
  object (it gave `{}`), and a hole among the `items` of a `tuple`.
- `make`: `-0` comes out of an `enum` and of `tags` as `0`, as it does from
  every other type.
- `make`: the error of a `union` that has no option for the input shows the
  first 50 characters of it, on one line; it repeated all of it.
- `make`: the `options` of a `union` written as an array are matched by index
  only; the text `'length'` was taken for one of them and threw an error.
- `safe_int`, `safe_float`: `min` and `max` are cleaned like the input, so
  `NaN` as a bound no longer makes the result `NaN`, and `safe_int` no longer
  returns a fraction.

## 0.4.1 - 2026/11/18

- `make`: nesting ends with an error after 256 calls instead of 1,024, before
  the stack overflows. A tree can be 127 levels deep; it was 255.
- `make`: `before`, `after` and `nullable` written next to the name of a type
  that is registered as plain props now work; they were ignored.
- `make`: an option of a `union` that has the discriminator among its own
  props can no longer overwrite it.

## 0.4.0 - 2026/09/02

- `make`: `nullable`, `before`, `after` and `optional` are modifiers in the
  object shorthand too. A property with one of these names needs the explicit
  form, `{type: 'obj', props: {...}}`; before, the shorthand returned it.
- `make`: only the input's own properties are read, not inherited ones.
- `make`: a hole in an array becomes the default of its type.
- `make`: a registered type can be the name of another one: `{id: 'str'}`.

## 0.3.0 - 2026/08/19

- `make`: the discriminator of a `union` comes out as the name of the matched
  option: `1` gives `'1'`, `false` gives `'false'`, `['text']` gives `'text'`.
- `make`: `min` above `max` throws an error, in `int` and in `float`.
- `make`: with `nullable`, `null` and `undefined` give `null` at once;
  `before` and `after` are not called. A `before` that returns one of them
  gives `null` too.
- `make`: a registered type named like a built-in one throws an error.
- `make`: names that every object inherits, such as `constructor`, are no
  longer taken for types or for options of a `union`.
- `make`: an input that cannot be turned into a text no longer makes an `enum`
  or a `union` throw; it gives the default.
- `make`: nesting ends with an error after 1,024 calls.
- `is_int_gt` is new.
