const is_array = require('./is_array');
const is_fn = require('./is_fn');
const is_str = require('./is_str');
const safe_bool = require('./safe_bool');
const safe_float = require('./safe_float');
const safe_int = require('./safe_int');
const safe_obj = require('./safe_obj');
const safe_str = require('./safe_str');

const standard_types = {
    // {type: 'raw', nullable: false, before: input => input, after: out => out}
    raw: function (input) {
        return input;
    },
    // {type: 'any', default: undefined, nullable: false, before: input => input, after: out => out}
    any: function (input, params) {
        return input === undefined ? params.default : input;
    },
    // {type: 'null', nullable: false, before: input => input, after: out => out}
    // A shorthand for {type: 'const', value: null}
    null: function () {
        return null;
    },
    // {type: 'const', value: 123, nullable: false, before: input => input, after: out => out}
    const: function (input, params) {
        return params.value;
    },
    // {type: 'bool', default: false, nullable: false, before: input => input, after: out => out}
    bool: function (input, params) {
        return safe_bool(input, null) ?? safe_bool(params.default);
    },
    // {type: 'int', min: 0, max: 100, default: 0, nullable: false, before: input => input, after: out => out}
    int: function (input, params) {
        // A fraction is rounded into the range: 1 is not at least 1.5
        const min = safe_int(Math.ceil(safe_float(params.min, Number.MIN_SAFE_INTEGER)));
        const max = safe_int(Math.floor(safe_float(params.max, Number.MAX_SAFE_INTEGER)));
        if (min > max) {
            throw new Error(`[type=int] min should not exceed max: min=${min}, max=${max}`);
        }
        return safe_int(input, null, min, max) ?? Math.min(max, Math.max(min, safe_int(params.default)));
    },
    // {type: 'float', min: 0, max: 100, default: 0, nullable: false, before: input => input, after: out => out}
    float: function (input, params) {
        const min = safe_float(params.min, -Number.MAX_VALUE);
        const max = safe_float(params.max, Number.MAX_VALUE);
        if (min > max) {
            throw new Error(`[type=float] min should not exceed max: min=${min}, max=${max}`);
        }
        const default_value = Math.min(max, Math.max(min, safe_float(params.default)));
        return safe_float(input, default_value, min, max);
    },
    // {type: 'str', default: 'foo', nullable: false, before: input => input, after: out => out}
    str: function (input, params) {
        return safe_str(input, null) ?? safe_str(params.default);
    },
    // {type: 'enum', options: [], transform: v => v, nullable: false, before: input => input, after: out => out}
    enum: function (input, params) {
        if (!is_array(params.options) || params.options.length === 0) {
            throw new Error('[type=enum] should have at least one option');
        }
        let tmp = input;
        if (params.transform) {
            switch (typeof params.transform) {
            case 'object':
                if (has_own(params.transform, input)) {
                    tmp = params.transform[input];
                }
                break;
            case 'function':
                tmp = params.transform(input);
                break;
            }
        }
        if (params.options.includes(tmp)) {
            // includes takes -0 for 0
            return (tmp === 0) ? 0 : tmp;
        }
        return params.default === undefined ? params.options[0] : params.default;
    },
    // {type: 'array', of: __type__, min: 0, nullable: false, before: input => input, after: out => out}
    array: function (input, params, types) {
        // Read directly, not by a make of their own: for a small array that cost more than its items
        const of = get_own(params, 'of') === undefined ? 'raw' : params.of;
        const min = safe_int(get_own(params, 'min'), 0, 0);
        let out;
        if (is_array(input)) {
            // Array.from visits holes (map skips them), so sparse input yields defaults, not holes
            out = Array.from(input, v => make(v, of, types));
        }
        else if (min > 0) {
            out = [make(input, of, types)];
        }
        else {
            out = [];
        }
        while (out.length < min) {
            // undefined, not null: a missing item gets the default of its type, as in a tuple
            out.push(make(undefined, of, types));
        }
        return out;
    },
    // {type: 'tuple', items: [], nullable: false, before: input => input, after: out => out}
    tuple: function (input, params, types) {
        if (!is_array(params.items) || params.items.length === 0) {
            throw new Error('[type=tuple] should have at least one item');
        }
        const values = is_array(input) ? input : [];
        // Array.from visits holes (map skips them), so a hole among the items is an empty expression
        return Array.from(params.items, (v, i) => make(values[i], v, types));
    },
    // {type: 'tags', options: ['foo', 'bar', 'baz'], nullable: false, before: input => input, after: out => out}
    tags: function (input, params) {
        if (!is_array(params.options)) {
            throw new Error('[type=tags] should have options defined');
        }
        const all = new Set(params.options);
        // A Set keeps the order of the input, each value once, and -0 as 0
        const taken = new Set();
        if (is_array(input)) {
            input.forEach(function (tmp) {
                if (all.has(tmp)) {
                    taken.add(tmp);
                }
            });
        }
        return Array.from(taken);
    },
    // {type: 'obj', props: {...}, transform: v => v, nullable: false, before: input => input, after: out => out}
    obj: function (input, params, types) {
        if (params.transform && !is_fn(params.transform)) {
            throw new Error('[type=obj] transform should be a function');
        }
        if (params.props && (typeof params.props !== 'object')) {
            throw new Error('[type=obj] props should be an object');
        }
        const value_obj = safe_obj(params.transform ? params.transform(input) : input);
        return Object.fromEntries(Object.entries(params.props||{}).map(function ([k, v]) {
            // Own properties only: `{}` must never supply Object.prototype members
            // (constructor, toString, ...) to raw/any/function-typed props.
            const value = get_own(value_obj, k);
            if (v?.optional && value === undefined) {
                assert_valid_modifiers(v);
                return null;
            }
            return [k, make(value, v, types)];
        }).filter(v => v));
    },
    // {type: 'union', prop: 'kind', options: {...}, nullable: false, before: input => input, after: out => out}
    union: function (input, params, types) {
        // https://zod.dev/?id=discriminated-unions
        // Here is a construction for objects. This thing called "Discriminated unions" in zod language
        // [options] could be replaced by [match] as in PHP or Rust
        if (!params.options || typeof params.options !== 'object') {
            throw new Error('[type=union] should have options defined');
        }
        const prop = params.prop ?? 'type';
        // Own property only, so `{}` never matches an option through Object.prototype
        const value = get_own(input, prop);

        let matched = value;
        let type = own_key(params.options, matched);
        let expr2 = type === undefined ? undefined : params.options[type];
        if (!expr2) {
            matched = params.default;
            type = own_key(params.options, matched);
            expr2 = type === undefined ? undefined : params.options[type];
        }
        if (!expr2) {
            throw new Error(`Union type option not found: prop=${prop}, value=${input_label(value)}, default=${safe_str(params.default, typeof params.default)}`);
        }
        const discriminator = discriminator_from_key(type, matched);
        // An option may list the discriminator among its own props. It is written first
        // to stay the first key, and again last so the option cannot overwrite it.
        return {[prop]: discriminator, ...make(input, expr2, types), [prop]: discriminator};
    },
};

function get_own(input, key)
{
    return has_own(input, key) ? input[key] : undefined;
}

function has_own(input, key)
{
    try {
        return !!input && Object.hasOwn(input, key);
    }
    catch (error) {
        return false;
    }
}

// Render a schema value for an error message; the rendering itself must not
// throw (Symbol, Object.create(null), poison objects).
function type_label(value)
{
    try {
        return String(value);
    }
    catch (error) {
        return typeof value;
    }
}

// Render a value of the input for an error message. The message may end up in a
// log, so the value is cut short and stays on one line.
function input_label(value)
{
    const text = safe_str(value, typeof value);
    const short = (text.length > 50) ? `${text.slice(0, 50)}...` : text;
    return JSON.stringify(short).slice(1, -1);
}

// Coerce [key] into a property-key string and return it when it is an own
// property of [input] that Object.keys would list: 'length' is no option of a
// union whose options are an array. Keys whose string coercion throws match nothing.
function own_key(input, key)
{
    try {
        const tmp = `${key}`;
        return (!!input && Object.prototype.propertyIsEnumerable.call(input, tmp)) ? tmp : undefined;
    }
    catch (error) {
        return undefined;
    }
}

// The output discriminator of a union is made from the matched option key, so raw input
// never leaks into the result. Keys are strings: a boolean or a number that matched one
// gets its type back, or `false` would come out as 'false', which counts as true.
function discriminator_from_key(key, matched)
{
    if (typeof matched === 'boolean') {
        return key === 'true';
    }
    if (Number.isFinite(matched)) {
        return Number(key);
    }
    return key;
}

// In the object shorthand [before], [after], [nullable] and [optional] are modifiers,
// never props. A type written under one of these names is a prop somebody expects to
// get, so refuse it instead of dropping it.
function assert_valid_modifiers(expr)
{
    if (!is_shorthand(expr)) {
        // A type names its own parameters as it likes
        return;
    }
    if (expr.before && !is_fn(expr.before)) {
        throw new Error("[before] should be a function; a prop of this name needs {type: 'obj', props: {...}}");
    }
    if (expr.after && !is_fn(expr.after)) {
        throw new Error("[after] should be a function; a prop of this name needs {type: 'obj', props: {...}}");
    }
    if (is_type_like(expr.nullable)) {
        throw new Error("[nullable] should be a boolean; a prop of this name needs {type: 'obj', props: {...}}");
    }
    if (is_type_like(expr.optional)) {
        throw new Error("[optional] should be a boolean; a prop of this name needs {type: 'obj', props: {...}}");
    }
}

function is_type_like(value)
{
    return !!value && (is_str(value) || is_fn(value) || (typeof value === 'object'));
}

// An object is written short in two ways: without [type], or with a prop named [type],
// whose own type is then wrapped into an array.
function is_shorthand(expr)
{
    return !('type' in expr) || is_array(expr.type);
}

function obj_from_shorthand(expr)
{
    assert_valid_modifiers(expr);
    // [optional] was already read by the enclosing obj
    const {nullable, before, after, optional, ...props} = expr;
    if (is_array(expr.type)) {
        if (expr.type.length !== 1) {
            throw new Error('[type] as an array should have one item, the type of a prop named type');
        }
        props.type = expr.type[0];
    }
    return {type: 'obj', props, nullable, before, after};
}

// A custom type expressed as another one: by its name alone ({id: 'str'}), or with
// parameters of its own ({id: {type: 'int', min: 1}}).
function is_alias(custom_type)
{
    if (is_str(custom_type)) {
        return true;
    }
    return !!custom_type && (typeof custom_type === 'object') && !is_array(custom_type) && !is_shorthand(custom_type);
}

// ✳️ type aliases (custom types expressed as another custom types — topmost properties should have priority)
// const types = {
//     int_0_100: {type: 'int', min: 0, max: 100, default: 1},
//     // The intention here - is to reuse type int_0_100 the way it was configured, just set max to 10.
//     int_0_10: {type: 'int_0_100', max: 10},
// }
// A chain of names is followed in a loop. A call per name is not counted by the depth,
// so with a long chain the stack would end before the cap fires.
function expand_aliases(expr, types)
{
    const path = [];

    let out = expr;
    let custom_type = get_own(types, expr.type);
    while (is_alias(custom_type)) {
        if (path.includes(out.type)) {
            throw new Error(`Circular type alias: ${[...path, out.type].join(' -> ')}`);
        }
        path.push(out.type);
        out = is_str(custom_type) ? {...out, type: custom_type} : {...merge_params(custom_type, out), type: custom_type.type};
        // The name of a built-in is the end of a chain, also when the registry has that name
        custom_type = has_own(standard_types, out.type) ? undefined : get_own(types, out.type);
    }
    return out;
}

// The topmost parameters have priority, but one that is undefined was not given:
// {type: 'size', max: undefined} keeps the max of size.
function merge_params(custom_type, expr)
{
    const out = {...custom_type, ...expr};
    for (const key of Object.keys(custom_type)) {
        if (out[key] === undefined) {
            out[key] = custom_type[key];
        }
    }
    return out;
}

// A type that expands itself through defaults ({a: {b: 'a'}}, or an array of
// itself with min > 0) recurses forever; the circular check of the aliases only
// covers name -> name chains. Every level of the value (a prop, an item, a union
// option) passes through make(), so depth is capped here. The cap has to fire
// while the JavaScript stack still holds: measured in fresh processes, the stack
// ends after about 350 to 800 nested calls, depending on the types and the runtime.
const max_depth = 256;

let depth = 0;
let is_reset_queued = false;

/**
 * Make values from spec. Kind of class/type factory.
 */
function make(input, expr, types)
{
    if (depth >= max_depth) {
        throw new Error('Type recursion too deep: circular type or overly deep input');
    }
    if (!is_reset_queued) {
        Promise.resolve().then(reset_depth);
        is_reset_queued = true;
    }
    depth++;
    try {
        return make_impl(input, expr, types);
    }
    finally {
        depth--;
    }
}

// A time limit of Node's vm module ends a call without its [finally], and the depth stays up.
// make is synchronous: when a promise is settled no call is running, so the depth is zero.
function reset_depth()
{
    is_reset_queued = false;
    depth = 0;
}

function make_impl(input, expr, types)
{
    if (!expr) {
        throw new Error('Empty expressions are not allowed');
    }

    if (is_str(expr) || is_fn(expr)) {
        return make_impl(input, {type: expr}, types);
    }

    if (typeof expr !== 'object') {
        throw new Error(`Invalid expression: ${String(expr)}`);
    }

    // 🩼 When `expr` is an object, it is the same as `{type: 'obj', props: ...}`, unless it has `type` property.
    //    Reserved modifiers stay modifiers here; a prop with one of these names needs the
    //    explicit {type: 'obj', props: {...}} form.
    // 🩼 A way to remove special meaning from `type` property is to wrap its value into array
    if (is_shorthand(expr)) {
        // Through make_impl, not make: rewriting an expression is not a level of depth
        return make_impl(input, obj_from_shorthand(expr), types);
    }

    // 🤯 {type: 'array', of: 'int', min: 5, nullable: true}
    if (expr.nullable && (input === null || input === undefined)) {
        return null;
    }

    // Standard types
    const standard_type = get_own(standard_types, expr.type);
    if (standard_type) {
        // A registry entry named like a built-in can never be reached — refuse it loudly.
        if (has_own(types, expr.type)) {
            throw new Error(`Custom type shadows built-in: ${expr.type}`);
        }
        return convert(input => standard_type(input, expr, types));
    }

    // Custom types

    if (is_fn(expr.type)) {
        return convert(input => expr.type(input, expr, types));
    }

    const custom_type = get_own(types, expr.type);
    if (is_alias(custom_type)) {
        return make_impl(input, expand_aliases(expr, types), types);
    }
    if (custom_type) {
        if (is_fn(custom_type)) {
            return convert(input => custom_type(input, expr, types));
        }
        if (is_array(custom_type)) {
            // 💎 Could be a tuple
            throw new Error('Type defined as array');
        }
        if (typeof custom_type !== 'object') {
            throw new Error(`Invalid custom type: ${type_label(expr.type)}`);
        }
        // Custom type written short is a set of props for [obj]. What the expression that
        // referred to it adds stays on top, as with an alias, never among the props.
        const {type, optional, ...use_site} = expr;
        return make_impl(input, merge_params(obj_from_shorthand(custom_type), use_site), types);
    }

    throw new Error(`Invalid type: ${type_label(expr.type)}`);

    function convert(fn) {
        const input2 = before(input);
        if (expr.nullable && (input2 === null || input2 === undefined)) {
            return null;
        }
        return after(fn(input2));
    }
    function before(input) {
        if (is_fn(expr.before)) {
            return expr.before(input);
        }
        return input;
    }
    function after(out) {
        if (is_fn(expr.after)) {
            return expr.after(out);
        }
        return out;
    }
}

module.exports = make;
