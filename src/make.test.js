const assert = require('assert');
const edge_values = require('./edge_values');
const is_num = require('./is_num');
const is_str = require('./is_str');
const make = require('./make');
const safe_int = require('./safe_int');
const safe_str = require('./safe_str');
const {describe, it} = require('node:test');
const {spawnSync} = require('node:child_process');
const vm = require('node:vm');

const SP = Symbol();

describe('make', function () {
    describe('expr', function () {
        it('should throw "Empty expressions are not allowed"', function () {
            assert.throws(() => make(), new Error('Empty expressions are not allowed'));
        });
        it('should throw "Invalid expression" for unsupported expressions', function () {
            assert.throws(() => make('', true), new Error('Invalid expression: true'));
            assert.throws(() => make('', 5), new Error('Invalid expression: 5'));
        });
        it('should throw "Type defined as array"', function () {
            assert.throws(() => make('', 'apple', {apple: []}), new Error('Type defined as array'));
        });
        it('should throw "Circular type alias" with the alias path', function () {
            const types = {a: {type: 'b'}, b: {type: 'a'}};
            assert.throws(() => make('', 'a', types), new Error('Circular type alias: a -> b -> a'));
        });
        it('should support recursive types bounded by input', function () {
            const types = {node: {label: 'str', children: {type: 'array', of: 'node'}}};
            const actual = make({label: 'a', children: [{label: 'b'}, 'junk']}, 'node', types);
            assert.deepStrictEqual(actual, {label: 'a', children: [
                {label: 'b', children: []},
                {label: '', children: []},
            ]});
        });
        it('should throw "Type recursion too deep" when a type expands itself through defaults', function () {
            const expected = new Error('Type recursion too deep: circular type or overly deep input');
            assert.throws(() => make(null, 'a', {a: {b: 'a'}}), expected);
            assert.throws(() => make(null, 'node', {node: {children: {type: 'array', of: 'node', min: 1}}}), expected);
            // The depth counter unwinds with the throw, so the next call starts clean.
            assert.strictEqual(make('x', 'str'), 'x');
        });
        it('should cap the depth at the same level however a recursive type is written', function () {
            const expected = new Error('Type recursion too deep: circular type or overly deep input');
            const nest = (leaf, wrap, levels) => {
                let out = leaf;
                for (let i = 1; i < levels; i++) {
                    out = wrap(out);
                }
                return out;
            };
            const tree = levels => nest({label: 'x', children: []}, v => ({label: 'n', children: [v]}), levels);
            const as_props = {node: {label: 'str', children: {type: 'array', of: 'node'}}};
            const as_obj = {node: {type: 'obj', props: {label: 'str', children: {type: 'array', of: 'node'}}}};
            // An object and its array are two levels of depth: 128 levels of such a tree fit under the cap of 256
            assert.deepStrictEqual(make(tree(128), 'node', as_props), tree(128));
            assert.deepStrictEqual(make(tree(128), 'node', as_obj), tree(128));
            assert.throws(() => make(tree(129), 'node', as_props), expected);
            assert.throws(() => make(tree(129), 'node', as_obj), expected);
            // An array of arrays is one level of depth each
            const arrays = levels => nest([], v => [v], levels);
            assert.deepStrictEqual(make(arrays(256), 'a', {a: {type: 'array', of: 'a'}}), arrays(256));
            assert.throws(() => make(arrays(257), 'a', {a: {type: 'array', of: 'a'}}), expected);
        });
        it('should forget the depth of a call that a time limit ended', async function () {
            // Every such call leaves about 60 levels behind: five of them would fill the cap
            let expr = () => { for (;;) {} };
            for (let i = 0; i < 60; i++) {
                expr = {a: expr};
            }
            const context = vm.createContext({fn: () => make({}, expr)});
            for (let i = 0; i < 6; i++) {
                assert.throws(() => vm.runInContext('fn()', context, {timeout: 20}), {code: 'ERR_SCRIPT_EXECUTION_TIMEOUT'});
                await null;
            }
            assert.deepStrictEqual(make({a: {b: 5}}, {a: {b: 'int'}}), {a: {b: 5}});
        });
        it('should throw "Type recursion too deep", never a stack overflow, in a fresh process', function () {
            // A fresh process is the worst case: frames are larger before the code is optimized.
            // Each case gets 5,000 levels of input, from an empty stack and from 2,000 frames deep.
            const script = `
                const make = require(${JSON.stringify(require.resolve('./make'))});
                const nest = (leaf, wrap) => { let out = leaf; for (let i = 0; i < 5000; i++) out = wrap(out); return out; };
                const tree = nest({label: 'x', children: []}, v => ({label: 'n', children: [v]}));
                const cases = {
                    props: () => make(tree, 'node', {node: {label: 'str', children: {type: 'array', of: 'node'}}}),
                    obj: () => make(tree, 'node', {node: {type: 'obj', props: {label: 'str', children: {type: 'array', of: 'node'}}}}),
                    array: () => make(nest([], v => [v]), 'a', {a: {type: 'array', of: 'a'}}),
                    aliases: () => make(nest([], v => [v]), 'a0', {
                        ...Object.fromEntries(Array.from({length: 12}, (_, i) => ['a' + i, {type: 'a' + (i + 1)}])),
                        a12: {type: 'array', of: 'a0'},
                    }),
                    fn: () => make(tree, 'node', {node: (v, expr, types) => ({children: make(v && v.children, {type: 'array', of: 'node'}, types)})}),
                    defaults: () => make(null, 'a', {a: {b: 'a'}}),
                };
                const down = (frames, fn) => frames > 0 ? down(frames - 1, fn) : fn();
                try {
                    down(+process.argv[2], cases[process.argv[1]]);
                    console.log('no error');
                }
                catch (error) {
                    console.log(error.message);
                }
            `;
            ['props', 'obj', 'array', 'aliases', 'fn', 'defaults'].forEach(function (name) {
                [0, 2000].forEach(function (frames) {
                    const actual = spawnSync(process.execPath, ['-e', script, name, String(frames)], {encoding: 'utf8'}).stdout.trim();
                    assert.strictEqual(actual, 'Type recursion too deep: circular type or overly deep input', `${name}, ${frames} frames deep`);
                });
            });
        });
        it('should throw "Invalid type" for unknown type names', function () {
            assert.throws(() => make('', 'strx'), new Error('Invalid type: strx'));
            assert.throws(() => make('', 'strx', {apple: 'str'}), new Error('Invalid type: strx'));
        });
        it('should throw "Custom type shadows built-in" for registry entries named like built-ins', function () {
            assert.throws(() => make('5', 'int', {int: v => v}), new Error('Custom type shadows built-in: int'));
            assert.strictEqual(make('5', 'int', {int5: v => v}), 5);
        });
        it('should resolve only own properties as type names', function () {
            assert.throws(() => make('', 'constructor'), new Error('Invalid type: constructor'));
            assert.strictEqual(make('foo', 'constructor', {constructor: v => `[${v}]`}), '[foo]');
        });
        it('should follow a chain of aliases to its end, the topmost parameters having priority', function () {
            const types = {a: {type: 'b', max: 10}, b: 'c', c: {type: 'd', min: 5, max: 50}, d: {type: 'int', min: 0, default: 7}};
            assert.deepStrictEqual([99, -1, 'junk'].map(v => make(v, 'a', types)), [10, 5, 7]);
            assert.strictEqual(make(99, {type: 'a', max: 20}, types), 20);
            assert.throws(() => make(5, 'a', {...types, d: 'b'}), new Error('Circular type alias: a -> b -> c -> d -> b'));
            // the end of a chain is checked as if it was asked for directly
            assert.throws(() => make(5, 'a', {...types, int: 'str'}), new Error('Custom type shadows built-in: int'));
            assert.throws(() => make(5, 'a', {...types, d: 'e'}), new Error('Invalid type: e'));
            assert.throws(() => make(5, 'a', {...types, d: []}), new Error('Type defined as array'));
        });
        it('should keep a parameter of a custom type when the expression has it undefined', function () {
            const types = {
                size: {type: 'int', min: 0, max: 100, default: 7},
                small: {type: 'size', max: undefined, default: undefined},
                rect: {w: 'int', after: v => ({...v, area: v.w*v.w})},
            };
            assert.strictEqual(make(5000, {type: 'size', max: undefined}, types), 100);
            assert.strictEqual(make('junk', {type: 'size', default: undefined}, types), 7);
            assert.deepStrictEqual([5000, 'junk'].map(v => make(v, 'small', types)), [100, 7]);
            assert.deepStrictEqual(make({w: 2}, {type: 'rect', after: undefined}, types), {w: 2, area: 4});
            // null is a value: it takes the limit away
            assert.strictEqual(make(5000, {type: 'size', max: null}, types), 5000);
        });
        it('should accept a string registry entry as an alias by name', function () {
            assert.strictEqual(make(5, 'id', {id: 'str'}), '5');
            assert.strictEqual(make('7', 'id', {id: 'uint', uint: {type: 'int', min: 0}}), 7);
            assert.throws(() => make(5, 'id', {id: 'id'}), new Error('Circular type alias: id -> id'));
        });
        it('should throw "Invalid custom type" for registry entries which are not expressions', function () {
            assert.throws(() => make(5, 'id', {id: 5}), new Error('Invalid custom type: id'));
            assert.throws(() => make(5, 'id', {id: true}), new Error('Invalid custom type: id'));
        });
        it('should render unprintable type names in "Invalid type" instead of throwing a TypeError', function () {
            assert.throws(() => make('', {type: Symbol('q')}), new Error('Invalid type: Symbol(q)'));
            assert.throws(() => make('', {type: Object.create(null)}), new Error('Invalid type: object'));
        });
        it('should treat reserved modifiers as modifiers in the object shorthand', function () {
            assert.strictEqual(make(null, {nullable: true, a: 'int'}), null);
            assert.deepStrictEqual(make({}, {nullable: true, a: 'int'}), {a: 0});
            assert.deepStrictEqual(make({a: 1}, {a: 'int', before: () => ({a: 7})}), {a: 7});
            assert.deepStrictEqual(make({a: 1}, {a: 'int', after: out => ({...out, b: 1})}), {a: 1, b: 1});
            // optional is honored by the enclosing obj and never becomes a prop
            assert.deepStrictEqual(make({}, {x: {a: 'int', optional: true}}), {});
            assert.deepStrictEqual(make({x: {}}, {x: {a: 'int', optional: true}}), {x: {a: 0}});
            // a prop named like a modifier needs the explicit form
            assert.deepStrictEqual(make({after: 2}, {type: 'obj', props: {after: 'int'}}), {after: 2});
        });
        it('should refuse a prop named like a modifier in a shorthand instead of dropping it', function () {
            const error_by_name = {
                before: new Error("[before] should be a function; a prop of this name needs {type: 'obj', props: {...}}"),
                after: new Error("[after] should be a function; a prop of this name needs {type: 'obj', props: {...}}"),
                nullable: new Error("[nullable] should be a boolean; a prop of this name needs {type: 'obj', props: {...}}"),
                optional: new Error("[optional] should be a boolean; a prop of this name needs {type: 'obj', props: {...}}"),
            };
            for (const [name, error] of Object.entries(error_by_name)) {
                for (const type of ['str', {type: 'str'}, {w: 'int'}]) {
                    const props = {limit: 'int', [name]: type};
                    const escaped = {type: ['str'], ...props};
                    for (const expr of [props, escaped]) {
                        assert.throws(() => make({}, expr), error);
                        assert.throws(() => make({}, 'page', {page: expr}), error);
                        // nullable and optional must not answer before the check
                        assert.throws(() => make(null, expr), error);
                        assert.throws(() => make({}, {page: expr}), error);
                    }
                    // the explicit form has the prop
                    assert.deepStrictEqual(Object.keys(make({}, {type: 'obj', props})), ['limit', name]);
                }
            }
            // a function is a hook under before and after, and a type under the other two
            assert.throws(() => make({}, {limit: 'int', nullable: v => v}), error_by_name.nullable);
            assert.throws(() => make({}, {limit: 'int', optional: v => v}), error_by_name.optional);
        });
        it('should accept modifiers which are off or merely truthy', function () {
            for (const off of [undefined, null, false, 0, '']) {
                const expr = {before: off, after: off, nullable: off, optional: off, a: 'int'};
                assert.deepStrictEqual(make({a: 1}, expr), {a: 1});
            }
            assert.strictEqual(make(null, {nullable: 1, a: 'int'}), null);
            assert.deepStrictEqual(make({}, {x: {optional: 1, a: 'int'}}), {});
        });
        it('should let a type have parameters named like modifiers', function () {
            function not_before(input, params) {
                return (input > params.after) ? input : params.after;
            }
            assert.strictEqual(make('2025', {type: not_before, after: '2026'}), '2026');
            assert.strictEqual(make('2027', {type: 'not_before', after: '2026'}, {not_before}), '2027');
            assert.deepStrictEqual(make({}, {x: {type: not_before, after: '2026', optional: true}}), {});
        });
        it('should keep the modifiers of an expression that refers to a registry type written as props', function () {
            const types = {position: {top: 'int', left: 'int'}};
            assert.strictEqual(make({top: 5}, {type: 'position', after: () => 'AFTER'}, types), 'AFTER');
            assert.deepStrictEqual(make({top: 5}, {type: 'position', before: () => ({top: 99})}, types), {top: 99, left: 0});
            assert.strictEqual(make('', {type: 'position', nullable: true, before: v => v || null}, types), null);
            // one alias away, and as a union option
            assert.strictEqual(make({top: 5}, 'p3', {...types, p3: {type: 'position', after: () => 'AFTER'}}), 'AFTER');
            const union = {type: 'union', prop: 'kind', options: {a: {type: 'position', before: () => ({top: 99})}}};
            assert.deepStrictEqual(make({kind: 'a', top: 5}, union, types), {kind: 'a', top: 99, left: 0});
        });
        it('should let the referring expression win over the modifiers a props type sets itself, and keep the rest', function () {
            const types = {position: {nullable: true, after: out => ({...out, by: 'type'}), top: 'int'}};
            assert.deepStrictEqual(make({top: 5}, 'position', types), {top: 5, by: 'type'});
            assert.deepStrictEqual(make({top: 5}, {type: 'position', after: out => ({...out, by: 'use'})}, types), {top: 5, by: 'use'});
            // nullable set by the type itself stays when the reference adds only a hook
            assert.strictEqual(make(null, {type: 'position', after: out => ({...out, by: 'use'})}, types), null);
        });
        it('should give the same result for a registry type written as props and written with type obj', function () {
            const exprs = [
                {type: 'position', after: out => ({...out, seen: true})},
                {type: 'position', before: v => (v && typeof v === 'object') ? {...v, top: 1} : v},
                {type: 'position', nullable: true, before: v => v || null},
                {type: 'position', nullable: true},
                {type: 'position', transform: v => (v && typeof v === 'object') ? {...v, left: 2} : v},
            ];
            const as_props = {position: {top: 'int', left: 'int'}};
            const as_obj = {position: {type: 'obj', props: {top: 'int', left: 'int'}}};
            // the same with a prop named type
            const as_props_typed = {position: {top: 'int', type: ['str'], left: 'int'}};
            const as_obj_typed = {position: {type: 'obj', props: {top: 'int', type: 'str', left: 'int'}}};
            edge_values.forEach(function (item) {
                exprs.forEach(function (expr, i) {
                    assert.deepStrictEqual(make(item.value, expr, as_props), make(item.value, expr, as_obj), `${item.label} #${i}`);
                    assert.deepStrictEqual(make(item.value, expr, as_props_typed), make(item.value, expr, as_obj_typed), `${item.label} #${i}, typed`);
                });
            });
        });
        it('should give what an expression adds to the registry type it refers to, never to the props of that type', function () {
            const types = {shape: {type: ['str'], w: 'int'}};
            const transform = v => ({type: v.kind, w: v.width});
            assert.deepStrictEqual(make({kind: 'box', width: 5}, {type: 'shape', transform}, types), {type: 'box', w: 5});
            // no parameter of obj, so it is ignored, as with {type: 'obj'}
            assert.deepStrictEqual(make({type: 'box', w: 5}, {type: 'shape', default: 5}, types), {type: 'box', w: 5});
        });
        it('should throw when type is escaped with anything but one item', function () {
            const expected = new Error('[type] as an array should have one item, the type of a prop named type');
            assert.throws(() => make({}, {type: ['str', 'int']}), expected);
            assert.throws(() => make({}, {type: []}), expected);
            assert.throws(() => make({}, 'shape', {shape: {type: ['str', 'int']}}), expected);
        });
        it('should keep the order of the schema when type is escaped as an object property', function () {
            const expr = {w: 'int', type: ['str'], h: 'int'};
            assert.deepStrictEqual(Object.keys(make({}, expr)), ['w', 'type', 'h']);
            assert.deepStrictEqual(Object.keys(make({}, 'shape', {shape: expr})), ['w', 'type', 'h']);
        });
        it('should strip optional from props when type is escaped as an object property', function () {
            assert.deepStrictEqual(make({}, {x: {type: ['str'], optional: true}}), {});
            assert.deepStrictEqual(make({x: {type: 'q'}}, {x: {type: ['str'], optional: true}}), {x: {type: 'q'}});
        });
        it('should accept function', function () {
            const actual = make('foo', v => `[${v}]`);
            assert.deepStrictEqual(actual, '[foo]');
        });
        it('should accept string -> {type: "str"}', function () {
            const actual = make('', 'str');
            const expected = make('', {type: 'str'});
            assert.deepStrictEqual(actual, expected);
        });
        it('should accept nullable', function () {
            const actual = make(null, {type: 'str', nullable: true});
            const expected = null;
            assert.deepStrictEqual(actual, expected);
        });
        it('should accept object without [type] property -> {type: "obj", props: ...}', function () {
            const actual = make(null, {foo: 'str', bar: 'int', baz: 'bool'});
            const expected = make(null, {type: 'obj', props: {foo: 'str', bar: 'int', baz: 'bool'}});
            assert.deepStrictEqual(actual, expected);
        });
        it('should accept object type property as array -> {type: "obj", props: {..., type: [0]}}', function () {
            const actual = make(null, {type: ['str'], foo: 'str', bar: 'int', baz: 'bool'});
            const expected = make(null, {type: 'obj', props: {type: 'str', foo: 'str', bar: 'int', baz: 'bool'}});
            assert.deepStrictEqual(actual, expected);
        });
        it('should preserve reserved modifiers when type is escaped as an object property', function () {
            const expr = {
                type: ['str'],
                width: 'int',
                nullable: true,
                before: input => ({...input, width: '5'}),
                after: out => ({...out, width: out.width + 1}),
            };
            assert.deepStrictEqual(make({}, expr), {type: '', width: 6});
        });
        it('🩼 When `expr` is an object , it is the same as `{type: "obj", props: ...}`, unless it has `type` property.', function () {
            assert.deepStrictEqual(make(null, {foo: 'int', bar: 'int'}), {foo: 0, bar: 0});
        });
        it('🩼 A way to remove special meaning from `type` property is to wrap its value into array', function () {
            assert.deepStrictEqual(make(null, {type: ['int'], foo: 'int', bar: 'int'}), {type: 0, foo: 0, bar: 0});
            assert.deepStrictEqual(make(null, {type: [{type: 'int', min: 15}], foo: 'int', bar: 'int'}), {type: 15, foo: 0, bar: 0});
        });
    });
    describe('built-in types • raw', function () {
        it('raw • always return input value', function () {
            assert.deepStrictEqual(make('ggg', 'raw'), 'ggg');
            assert.deepStrictEqual(make({foo: 1, bar: 2}, 'raw'), {foo: 1, bar: 2});
        });
    });
    describe('built-in types • any', function () {
        it('any • should return input untouched, including null and NaN', function () {
            assert.strictEqual(make('ggg', 'any'), 'ggg');
            assert.strictEqual(make(null, 'any'), null);
            assert.strictEqual(make(NaN, {type: 'any', default: 5}), NaN);
            const input = {foo: 1};
            assert.strictEqual(make(input, 'any'), input);
        });
        it('any • should return default only for undefined input', function () {
            assert.strictEqual(make(undefined, {type: 'any', default: 5}), 5);
            assert.strictEqual(make(undefined, 'any'), undefined);
            assert.strictEqual(make(null, {type: 'any', default: 5}), null);
        });
    });
    describe('built-in types • null', function () {
        it('null • always return null discarding any input provided', function () {
            assert.deepStrictEqual(make(1, 'null'), null);
            assert.deepStrictEqual(make({foo: 1, bar: 2}, 'null'), null);
        });
    });
    describe('built-in types • const', function () {
        it('const • always return predefined value discarding any input provided', function () {
            const types = {
                apple: {type: 'const', value: 'apple'},
            };
            assert.deepStrictEqual(make('ggg', 'apple', types), 'apple');
        });
    });
    describe('built-in types • bool', function () {
        it('should cast the default value to a valid range', function () {
            assert.deepStrictEqual(make(null, {type: 'bool', default: ''}), false);
        });
    });
    describe('built-in types • int', function () {
        it('should cast the default value to a valid range', function () {
            assert.deepStrictEqual(make(null, {type: 'int', default: ''}), 0);
        });
        it('should throw "[type=int] min should not exceed max"', function () {
            assert.throws(() => make(50, {type: 'int', min: 100, max: 0}), new Error('[type=int] min should not exceed max: min=100, max=0'));
        });
    });
    describe('built-in types • int, fractions in min and max', function () {
        it('should round them into the range', function () {
            const expr = {type: 'int', min: 1.5, max: 3.5};
            assert.deepStrictEqual([0, 1, 2, 3, 4, 'junk'].map(v => make(v, expr)), [2, 2, 2, 3, 3, 2]);
            assert.deepStrictEqual([-3, -2, -1].map(v => make(v, {type: 'int', min: -2.5, max: -1.5})), [-2, -2, -2]);
            assert.strictEqual(make(1, {type: 'int', min: '1.5'}), 2);
            assert.strictEqual(make(-5, {type: 'int', min: -0.5}), 0);
        });
        it('should throw when there is no integer between them', function () {
            assert.throws(() => make(0, {type: 'int', min: 0.2, max: 0.8}), new Error('[type=int] min should not exceed max: min=1, max=0'));
        });
    });
    describe('built-in types • float', function () {
        it('should cast the default value to a valid range', function () {
            assert.deepStrictEqual(make(null, {type: 'float', default: ''}), 0);
        });
        it('should throw "[type=float] min should not exceed max"', function () {
            assert.throws(() => make(0.5, {type: 'float', min: 1.5, max: 0.5}), new Error('[type=float] min should not exceed max: min=1.5, max=0.5'));
        });
    });
    describe('built-in types • str', function () {
        it('should cast the default value to a valid range', function () {
            assert.deepStrictEqual(make(null, {type: 'str', default: SP}), '');
        });
    });
    describe('built-in types • enum', function () {
        it('should throw "[type=enum] should have at least one option"', function () {
            assert.throws(() => make(null, 'enum'), new Error('[type=enum] should have at least one option'));
        });
        it('should apply transform function', function () {
            assert.deepStrictEqual(make('BAR', {type: 'enum', options: ['foo', 'bar'], transform: v => safe_str(v).toLowerCase()}), 'bar');
        });
        it('should call transform with the input alone', function () {
            // safe_int would take a second argument for its empty_value
            assert.strictEqual(make('junk', {type: 'enum', options: [1, 0], transform: safe_int}), 0);
            assert.strictEqual(make('x', {type: 'enum', options: [1, 2], transform: (...args) => args.length}), 1);
        });
        it('should apply transform object', function () {
            assert.deepStrictEqual(make('BAR', {type: 'enum', options: ['foo', 'bar'], transform: {BAR: 'bar'}}), 'bar');
        });
        it('should return default when input is not in options', function () {
            assert.deepStrictEqual(make('x', {type: 'enum', options: ['foo', 'bar'], default: 'bar'}), 'bar');
        });
        it('should return 0 for -0', function () {
            assert.strictEqual(make(-0, {type: 'enum', options: [1, 0]}), 0);
            assert.strictEqual(make('zero', {type: 'enum', options: [1, 0], transform: {zero: -0}}), 0);
        });
        it('should return the first option when default is undefined', function () {
            assert.strictEqual(make('x', {type: 'enum', options: ['foo', 'bar'], default: undefined}), 'foo');
            assert.strictEqual(make('x', {type: 'enum', options: ['foo', 'bar'], default: null}), null);
        });
        it('should return default when input cannot be used as a transform key', function () {
            const input = Object.create(null);
            const expr = {type: 'enum', options: ['foo'], default: SP, transform: {}};
            assert.strictEqual(make(input, expr), SP);
        });
    });
    describe('built-in types • array', function () {
        it('should pass basic tests for arrays', function () {
            assert.deepStrictEqual(make(null, {type: 'array', of: 'str'}), []);
            assert.deepStrictEqual(make('x', {type: 'array', of: 'str', min: 2}), ['x', '']);
            assert.deepStrictEqual(make(['1'], {type: 'array', of: 'int', min: 2}), [1, 0]);
        });
        it('arrays', function () {
            assert.deepStrictEqual(make(null, {type: 'array', of: 'bool'}), [], 'array of bool');
            assert.deepStrictEqual(make(null, {type: 'array', of: 'int'}), [], 'array of int');
            assert.deepStrictEqual(make(null, {type: 'array', of: 'float'}), [], 'array of float');
            assert.deepStrictEqual(make(null, {type: 'array', of: 'str'}), [], 'array of str');
        });
        it('array min=1', function () {
            assert.deepStrictEqual(make(null, {type: 'array', of: 'bool', min: 1}), [false], 'array of bool, min=1');
            assert.deepStrictEqual(make(null, {type: 'array', of: 'int', min: 1}), [0], 'array of int, min=1');
            assert.deepStrictEqual(make(null, {type: 'array', of: 'float', min: 1}), [0], 'array of float, min=1');
            assert.deepStrictEqual(make(null, {type: 'array', of: 'str', min: 1}), [''], 'array of str, min=1');
        });
        it('should fill sparse-array holes with defaults, never reproduce them', function () {
            const expr = {type: 'array', of: 'int'};
            assert.deepStrictEqual(make([,,], expr), [0, 0]);
            assert.deepStrictEqual(make([,1,], expr), [0, 1]);
            assert.ok(0 in make([,,], expr));
            assert.deepStrictEqual(make({a: [,,]}, {a: {type: 'array', of: 'str'}}), {a: ['', '']});
        });
        it('should pad with the default of the type, as for a hole and in a tuple', function () {
            const auto = {type: 'any', default: 'auto'};
            assert.deepStrictEqual(make({}, {sizes: {type: 'array', of: auto, min: 2}}), {sizes: ['auto', 'auto']});
            assert.deepStrictEqual(make([], {type: 'array', of: {type: 'enum', options: ['a', null]}, min: 1}), ['a']);
            assert.deepStrictEqual(make([], {type: 'array', of: (v = 'x') => v, min: 1}), ['x']);
            for (const of of ['raw', 'int', auto, {w: 'int'}, {type: 'int', nullable: true}]) {
                const padded = make([], {type: 'array', of, min: 2});
                assert.deepStrictEqual(padded, make([,,], {type: 'array', of}));
                assert.deepStrictEqual(padded, make([], {type: 'tuple', items: [of, of]}));
            }
        });
        it('array of bool, min=1', function () {
            assert.deepStrictEqual(make([0, -1, 'a'], {type: 'array', of: 'bool'}), [false, true, true], 'array of bool, min=1');
            assert.deepStrictEqual(make('a', {type: 'array', of: 'int'}), [], 'array of int');
            assert.deepStrictEqual(make(null, {type: 'array', of: 'float'}), [], 'array of float');
            assert.deepStrictEqual(make(null, {type: 'array', of: 'str'}), [], 'array of str');
        });
    });
    describe('built-in types • tuple', function () {
        it('should throw "[type=tuple] should have at least one item"', function () {
            assert.throws(() => make(null, 'tuple'), new Error('[type=tuple] should have at least one item'));
            assert.throws(() => make(null, {type: 'tuple', items: []}), new Error('[type=tuple] should have at least one item'));
        });
        it('should refuse a hole among the items, as it refuses undefined', function () {
            assert.throws(() => make([1, 2], {type: 'tuple', items: [, 'int']}), new Error('Empty expressions are not allowed'));
            assert.throws(() => make([1, 2], {type: 'tuple', items: [undefined, 'int']}), new Error('Empty expressions are not allowed'));
        });
    });
    describe('built-in types • tags', function () {
        it('should throw "[type=tags] should have options defined"', function () {
            assert.throws(() => make(null, 'tags'), new Error('[type=tags] should have options defined'));
        });
        it('should return empty array when input is not an array', function () {
            assert.deepStrictEqual(make(null, {type: 'tags', options: ['foo', 'bar']}), []);
            assert.deepStrictEqual(make('foo', {type: 'tags', options: ['foo', 'bar']}), []);
        });
        it('should remove duplicates', function () {
            assert.deepStrictEqual(make(['bar', 'foo', 'bar', 'foo'], {type: 'tags', options: ['foo', 'bar']}), ['bar', 'foo']);
            assert.deepStrictEqual(make([NaN, -0, 0, NaN], {type: 'tags', options: [0, NaN]}), [NaN, 0]);
        });
    });
    describe('built-in types • obj', function () {
        it('should use an empty object when transform returns null', function () {
            const expr = {type: 'obj', props: {name: 'str'}, transform: () => null};
            assert.deepStrictEqual(make({}, expr), {name: ''});
        });
        it('should drop input properties not listed in props', function () {
            const expr = {type: 'obj', props: {name: 'str', width: 'int'}};
            assert.deepStrictEqual(make({name: 'x', junk: 1, admin: true}, expr), {name: 'x', width: 0});
            // output keys are the spec's keys, in spec order, regardless of input
            assert.deepStrictEqual(Object.keys(make({width: 5, name: 'x', junk: 1}, expr)), ['name', 'width']);
        });
        it('should read props off any object-typed input, arrays included', function () {
            assert.deepStrictEqual(make(['a', 'b'], {0: 'str', length: 'int'}), {0: 'a', length: 2});
            assert.deepStrictEqual(make(['a', 'b'], {name: 'str', count: 'int'}), {name: '', count: 0});
            // Map/Set entries are not own props - collection data never leaks in
            assert.deepStrictEqual(make(new Map([['name', 'x']]), {name: 'str'}), {name: ''});
        });
        it('should read only own input properties, never Object.prototype members', function () {
            assert.deepStrictEqual(make({}, {constructor: 'raw', toString: 'any'}), {constructor: undefined, toString: undefined});
            assert.deepStrictEqual(make({}, {hasOwnProperty: v => typeof v}), {hasOwnProperty: 'undefined'});
            assert.deepStrictEqual(make({}, {toString: {type: 'str', optional: true}}), {});
            assert.deepStrictEqual(make(Object.create({name: 'inherited'}), {name: 'str'}), {name: ''});
            assert.deepStrictEqual(make({name: 'own'}, {name: 'str'}), {name: 'own'});
        });
        it('should throw "[type=obj] transform should be a function"', function () {
            assert.throws(() => make({}, {type: 'obj', props: {a: 'int'}, transform: 'zz'}), new Error('[type=obj] transform should be a function'));
        });
        it('should throw "Empty expressions are not allowed" for a nullish prop expression', function () {
            assert.throws(() => make({}, {x: null}), new Error('Empty expressions are not allowed'));
            assert.throws(() => make({}, {type: 'obj', props: {x: undefined}}), new Error('Empty expressions are not allowed'));
        });
        it('should throw "[type=obj] props should be an object"', function () {
            for (const props of [5, 'ab', true, () => ({a: 'int'})]) {
                assert.throws(() => make({a: 1}, {type: 'obj', props}), new Error('[type=obj] props should be an object'));
            }
            assert.deepStrictEqual(make({a: 1}, {type: 'obj', props: null}), {});
        });
    });
    describe('built-in types • union', function () {
        it('should match the items of an array of options by their index, and nothing else of the array', function () {
            const expr = {type: 'union', prop: 'version', default: 0, options: [{a: 'int'}, {b: 'int'}]};
            assert.deepStrictEqual(make({version: 1, b: 2}, expr), {version: 1, b: 2});
            assert.deepStrictEqual(make({version: 'length'}, expr), {version: 0, a: 0});
        });
        it('should throw "[type=union] should have options defined"', function () {
            assert.throws(() => make(null, 'union'), new Error('[type=union] should have options defined'));
            assert.throws(() => make(null, {type: 'union', options: 'a'}), new Error('[type=union] should have options defined'));
        });
        it('should throw "Union type option not found"', function () {
            assert.throws(() => make(null, {type: 'union', options: {}}), new Error(`Union type option not found: prop=type, value=undefined, default=undefined`));
        });
        it('should read the discriminator as an own property only', function () {
            const expr = {type: 'union', prop: 'kind', default: 'safe', options: {safe: {name: 'str'}, admin: {name: 'str'}}};
            assert.deepStrictEqual(make(Object.create({kind: 'admin'}), expr), {kind: 'safe', name: ''});
            assert.deepStrictEqual(make({kind: 'admin'}, expr), {kind: 'admin', name: ''});
        });
        it('should include the input value in the error message', function () {
            const expr = {type: 'union', prop: 'kind', options: {a: {v: 'str'}}};
            assert.throws(() => make({kind: 'x'}, expr), new Error(`Union type option not found: prop=kind, value=x, default=undefined`));
        });
        it('should show the first 50 characters of the input value in the error message, on one line', function () {
            const expr = {type: 'union', prop: 'kind', options: {a: {v: 'str'}}};
            const x50 = 'x'.repeat(50);
            assert.throws(() => make({kind: x50}, expr), new Error(`Union type option not found: prop=kind, value=${x50}, default=undefined`));
            assert.throws(() => make({kind: `${x50}y`}, expr), new Error(`Union type option not found: prop=kind, value=${x50}..., default=undefined`));
            assert.throws(() => make({kind: 'a\r\nb\u001b[2J'}, expr), new Error('Union type option not found: prop=kind, value=a\\r\\nb\\u001b[2J, default=undefined'));
        });
        it('should throw "Union type option not found" even when the discriminator cannot be coerced to a string', function () {
            const expr = {type: 'union', prop: 'kind', options: {a: {v: 'str'}}};
            assert.throws(() => make({kind: Object.create(null)}, expr), new Error(`Union type option not found: prop=kind, value=object, default=undefined`));
        });
        it('should write the discriminator to the same property it was read from, even when [prop] is falsy', function () {
            const expr = {type: 'union', prop: '', options: {a: {v: 'str'}}};
            assert.deepStrictEqual(make({'': 'a', v: 'ggg'}, expr), {'': 'a', v: 'ggg'});
        });
        it('should use default when discriminator matches an inherited option property', function () {
            const expr = {
                type: 'union',
                prop: 'kind',
                default: 'safe',
                options: {
                    safe: {name: 'str'},
                },
            };
            const actual = make({kind: 'constructor', admin: true}, expr);
            const expected = {kind: 'safe', name: ''};
            assert.deepStrictEqual(actual, expected);
        });
        it('should accept an explicitly defined option named like an inherited property', function () {
            const expr = {
                type: 'union',
                prop: 'kind',
                options: {
                    constructor: {name: 'str'},
                },
            };
            const actual = make({kind: 'constructor', name: 'admin'}, expr);
            const expected = {kind: 'constructor', name: 'admin'};
            assert.deepStrictEqual(actual, expected);
        });
        it('should preserve a __proto__ payload property without changing the output prototype', function () {
            const input = JSON.parse('{"kind":"safe","__proto__":{"admin":true}}');
            const expr = {
                type: 'union',
                prop: 'kind',
                options: {
                    safe: {
                        type: 'obj',
                        props: {['__proto__']: 'raw'},
                    },
                },
            };
            const actual = make(input, expr);
            const expected = Object.fromEntries([
                ['kind', 'safe'],
                ['__proto__', {admin: true}],
            ]);
            assert.deepStrictEqual(actual, expected);
        });
        it('should emit the matched option key, never the raw discriminator value', function () {
            const expr = {type: 'union', prop: 'kind', options: {text: {value: 'str'}}};
            assert.deepStrictEqual(make({kind: ['text'], value: 'x'}, expr), {kind: 'text', value: 'x'});
            assert.deepStrictEqual(make({kind: new String('text'), value: 'x'}, expr), {kind: 'text', value: 'x'});
            assert.deepStrictEqual(make({kind: {toString: () => 'text'}, value: 'x'}, expr), {kind: 'text', value: 'x'});
        });
        it('should keep the type of a boolean discriminator', function () {
            const expr = {type: 'union', prop: 'ok', default: false, options: {true: {id: 'str'}, false: {error: 'str'}}};
            assert.deepStrictEqual(make({ok: true, id: 'p1'}, expr), {ok: true, id: 'p1'});
            assert.deepStrictEqual(make({ok: false, error: 'x'}, expr), {ok: false, error: 'x'});
            // the default keeps its type too
            assert.deepStrictEqual(make({ok: 'BOGUS'}, expr), {ok: false, error: ''});
            assert.deepStrictEqual(make(null, {...expr, default: true}), {ok: true, id: ''});
            // it is the first key, wherever the input had it
            assert.deepStrictEqual(Object.keys(make({error: 'x', ok: false}, expr)), ['ok', 'error']);
            // option names match by their text, and a text stays a text
            assert.deepStrictEqual(make({ok: 'false'}, expr), {ok: 'false', error: ''});
            assert.deepStrictEqual(make({ok: new Boolean(false)}, expr), {ok: 'false', error: ''});
        });
        it('should keep the type of a number discriminator', function () {
            const expr = {type: 'union', prop: 'version', options: {0: {}, 1: {a: 'int'}, 2.5: {b: 'int'}, NaN: {}, Infinity: {}}};
            assert.deepStrictEqual(make({version: 1}, expr), {version: 1, a: 0});
            assert.deepStrictEqual(make({version: 2.5}, expr), {version: 2.5, b: 0});
            assert.deepStrictEqual(make({version: -0}, expr), {version: 0});
            // everything else comes out as the name of the option
            assert.deepStrictEqual(make({version: '1'}, expr), {version: '1', a: 0});
            assert.deepStrictEqual(make({version: [1]}, expr), {version: '1', a: 0});
            assert.deepStrictEqual(make({version: 1n}, expr), {version: '1', a: 0});
            assert.deepStrictEqual(make({version: new Number(1)}, expr), {version: '1', a: 0});
            assert.deepStrictEqual(make({version: NaN}, expr), {version: 'NaN'});
            assert.deepStrictEqual(make({version: Infinity}, expr), {version: 'Infinity'});
        });
        it('should keep the matched option key when an option declares the discriminator among its props', function () {
            const expr = {
                type: 'union',
                prop: 'kind',
                default: 'text',
                options: {
                    text: {kind: 'str', value: 'str'},
                    num: {kind: 'raw', value: 'int'},
                },
            };
            assert.deepStrictEqual(make({kind: 'BOGUS', value: 'x'}, expr), {kind: 'text', value: 'x'});
            assert.deepStrictEqual(make({kind: ['num'], value: 3}, expr), {kind: 'num', value: 3});
            assert.deepStrictEqual(make({kind: 'num', value: '7'}, expr), {kind: 'num', value: 7});
            assert.deepStrictEqual(make(null, expr), {kind: 'text', value: ''});
            // The discriminator stays the first key, wherever the input had it
            assert.deepStrictEqual(Object.keys(make({value: 'x', kind: 'num'}, expr)), ['kind', 'value']);
        });
        it('should return a member of the union, and the same one when made again, for every edge value', function () {
            const expr = {
                type: 'union',
                prop: 'kind',
                default: 'text',
                options: {
                    text: {kind: 'str', value: 'str'},
                    num: {kind: 'raw', value: 'int'},
                },
            };
            edge_values.forEach(function (item) {
                const out = make({kind: item.value, value: item.value}, expr);
                assert.ok(out.kind === 'text' || out.kind === 'num', item.label);
                assert.deepStrictEqual(make(out, expr), out, item.label);
            });
        });
        it('should give back the name of an option, or the boolean or number of that name, for every edge value', function () {
            const names = ['true', 'false', '0', '1', '-1', 'null', 'NaN', ''];
            const expr = {type: 'union', prop: 'kind', default: false, options: Object.fromEntries(names.map(v => [v, {value: 'str'}]))};
            for (const item of edge_values) {
                const out = make({kind: item.value}, expr);
                assert.ok(['string', 'boolean', 'number'].includes(typeof out.kind), item.label);
                assert.ok(names.includes(String(out.kind)), item.label);
                assert.deepStrictEqual(make(out, expr), out, item.label);
            }
        });
        it('should write a __proto__ discriminator as an own property', function () {
            const input = JSON.parse('{"__proto__":"safe","name":"admin"}');
            const expr = {
                type: 'union',
                prop: '__proto__',
                options: {
                    safe: {name: 'str'},
                },
            };
            const actual = make(input, expr);
            const expected = Object.fromEntries([
                ['__proto__', 'safe'],
                ['name', 'admin'],
            ]);
            assert.deepStrictEqual(actual, expected);
        });
    });
    describe('basic types', function () {
        it('defaults', function () {
            assert.deepStrictEqual(make(null, 'bool'), false);
            assert.deepStrictEqual(make(null, 'int'), 0);
            assert.deepStrictEqual(make(null, 'float'), 0);
            assert.deepStrictEqual(make(null, 'str'), '');
            assert.deepStrictEqual(make(null, 'array'), []);
            assert.deepStrictEqual(make(null, 'obj'), {});
        });
    });
    describe('nullable types should be marked explicitly', function () {
        it('null -> null', function () {
            assert.deepStrictEqual(make(null, {type: 'bool', nullable: true}), null);
            assert.deepStrictEqual(make(null, {type: 'int', nullable: true}), null);
            assert.deepStrictEqual(make(null, {type: 'float', nullable: true}), null);
            assert.deepStrictEqual(make(null, {type: 'str', nullable: true}), null);
            assert.deepStrictEqual(make(null, {type: 'array', nullable: true}), null);
            assert.deepStrictEqual(make(null, {type: 'obj', nullable: true}), null);
            assert.deepStrictEqual(make(null, {type: 'enum', nullable: true}), null);
        });
        it('undefined -> null', function () {
            assert.deepStrictEqual(make(undefined, {type: 'bool', nullable: true}), null);
            assert.deepStrictEqual(make(undefined, {type: 'int', nullable: true}), null);
            assert.deepStrictEqual(make(undefined, {type: 'float', nullable: true}), null);
            assert.deepStrictEqual(make(undefined, {type: 'str', nullable: true}), null);
            assert.deepStrictEqual(make(undefined, {type: 'array', nullable: true}), null);
            assert.deepStrictEqual(make(undefined, {type: 'obj', nullable: true}), null);
            assert.deepStrictEqual(make(undefined, {type: 'enum', nullable: true}), null);
        });
        it('should not run before for nullable null input', function () {
            let before_called = false;
            const value = make(null, {
                type: 'int',
                nullable: true,
                before: function () {
                    before_called = true;
                    return 5;
                },
            });
            assert.deepStrictEqual({value, before_called}, {value: null, before_called: false});
        });
        it('should not run after for nullable undefined input', function () {
            let after_called = false;
            const value = make(undefined, {
                type: 'int',
                nullable: true,
                after: function () {
                    after_called = true;
                    return 5;
                },
            });
            assert.deepStrictEqual({value, after_called}, {value: null, after_called: false});
        });
        it('should skip conversion and after when before returns a nullish value', function () {
            const before_inputs = [];
            let convert_called = false;
            let after_called = false;
            const expr = {
                type: function () {
                    convert_called = true;
                    return 5;
                },
                nullable: true,
                before: function (input) {
                    before_inputs.push(input);
                    return input === 'null' ? null : undefined;
                },
                after: function () {
                    after_called = true;
                    return 5;
                },
            };
            const values = [make('null', expr), make('undefined', expr)];
            assert.deepStrictEqual({values, before_inputs, convert_called, after_called}, {
                values: [null, null],
                before_inputs: ['null', 'undefined'],
                convert_called: false,
                after_called: false,
            });
        });
    });
    describe('edge cases', function () {
        it('NaN usually means that operands was malformed (e.g. 5/"8a")', function () {
            assert.deepStrictEqual(make(NaN, {type: 'bool', nullable: true}), false);
            assert.deepStrictEqual(make(NaN, {type: 'int', nullable: true}), 0);
            assert.deepStrictEqual(make(NaN, {type: 'float', nullable: true}), 0);
            assert.deepStrictEqual(make(NaN, {type: 'str', nullable: true}), '');
        });
        it('Infinity usually means division by zero', function () {
            assert.deepStrictEqual(make(Infinity, {type: 'bool', nullable: true}), true, '⚠️ gotcha');
            assert.deepStrictEqual(make(Infinity, {type: 'int', nullable: true}), Number.MAX_SAFE_INTEGER);
            assert.deepStrictEqual(make(Infinity, {type: 'float', nullable: true}), Number.MAX_VALUE, '⚠️ gotcha');
            assert.deepStrictEqual(make(Infinity, {type: 'str', nullable: true}), '');
        });
        it('-Infinity', function () {
            assert.deepStrictEqual(make(-Infinity, {type: 'bool', nullable: true}), true, '⚠️ gotcha');
            assert.deepStrictEqual(make(-Infinity, {type: 'int', nullable: true}), Number.MIN_SAFE_INTEGER);
            assert.deepStrictEqual(make(-Infinity, {type: 'float', nullable: true}), -Number.MAX_VALUE, '⚠️ gotcha');
            assert.deepStrictEqual(make(-Infinity, {type: 'str', nullable: true}), '');
        });
    });
    describe('should handle edge values', function () {
        edge_values.forEach(function (item) {
            it(item.label, function () {
                const actual = {
                    bool: make(item.value, 'bool'),
                    int: make(item.value, 'int'),
                    float: make(item.value, 'float'),
                    str: make(item.value, 'str'),
                };
                switch (item.label) {
                case "''":
                case 'null':
                case 'undefined':
                case 'NaN':
                    assert.deepStrictEqual(actual, {bool: false, int: 0, float: 0, str: ''});
                    break;
                case "'null'":
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 0, str: 'null'});
                    break;
                case "'undefined'":
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 0, str: 'undefined'});
                    break;
                case "'true'":
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 0, str: 'true'});
                    break;
                case "'false'":
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 0, str: 'false'});
                    break;
                case "'123'":
                    assert.deepStrictEqual(actual, {bool: true, int: 123, float: 123, str: '123'});
                    break;
                case "'15.99'":
                    assert.deepStrictEqual(actual, {bool: true, int: 15, float: 15.99, str: '15.99'});
                    break;
                case "' 42 '":
                    assert.deepStrictEqual(actual, {bool: true, int: 42, float: 42, str: ' 42 '});
                    break;
                case "'1e3'":
                    assert.deepStrictEqual(actual, {bool: true, int: 1000, float: 1000, str: '1e3'});
                    break;
                case "'0x1F'":
                    assert.deepStrictEqual(actual, {bool: true, int: 31, float: 31, str: '0x1F'});
                    break;
                case "'Infinity'":
                    assert.deepStrictEqual(actual, {bool: true, int: Number.MAX_SAFE_INTEGER, float: Number.MAX_VALUE, str: 'Infinity'});
                    break;
                case "'12px'":
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 0, str: '12px'});
                    break;
                case "'0'":
                case "' '":
                case "'NaN'":
                case "'1_000'":
                case "'\\ufeff'":
                case "'a\\0b'":
                case "'\\ud800'":
                case "'\\udfff'":
                case "'\\udc00\\ud800'":
                case "'a\\ud800b'":
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 0, str: item.value});
                    break;
                case 'true':
                    assert.deepStrictEqual(actual, {bool: true, int: 1, float: 1, str: 'true'});
                    break;
                case 'false':
                    assert.deepStrictEqual(actual, {bool: false, int: 0, float: 0, str: 'false'});
                    break;
                case '0.49':
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 0.49, str: '0.49'});
                    break;
                case '0.50':
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 0.5, str: '0.5'});
                    break;
                case '0.51':
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 0.51, str: '0.51'});
                    break;
                case '-0.49':
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: -0.49, str: '-0.49'});
                    break;
                case '-0.50':
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: -0.5, str: '-0.5'});
                    break;
                case '-0.51':
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: -0.51, str: '-0.51'});
                    break;
                case '0.1 + 0.2':
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 0.1 + 0.2, str: '0.30000000000000004'});
                    break;
                case '0n':
                case '0':
                case '-0':
                    assert.deepStrictEqual(actual, {bool: false, int: 0, float: 0, str: '0'});
                    break;
                case '10n**100n':
                    assert.deepStrictEqual(actual, {bool: true, int: Number.MAX_SAFE_INTEGER, float: 1e100, str: (10n ** 100n).toString()});
                    break;
                case '-(10n**100n)':
                    assert.deepStrictEqual(actual, {bool: true, int: Number.MIN_SAFE_INTEGER, float: -1e100, str: (-(10n ** 100n)).toString()});
                    break;
                case '1e100':
                    assert.deepStrictEqual(actual, {bool: true, int: Number.MAX_SAFE_INTEGER, float: 1e100, str: '1e+100'});
                    break;
                case '1e-100':
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 1e-100, str: '1e-100'});
                    break;
                case 'Infinity':
                case 'Number.POSITIVE_INFINITY':
                    assert.deepStrictEqual(actual, {bool: true, int: Number.MAX_SAFE_INTEGER, float: Number.MAX_VALUE, str: ''});
                    break;
                case '-Infinity':
                case 'Number.NEGATIVE_INFINITY':
                    assert.deepStrictEqual(actual, {bool: true, int: Number.MIN_SAFE_INTEGER, float: -Number.MAX_VALUE, str: ''});
                    break;
                case 'Number.MIN_VALUE':
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: Number.MIN_VALUE, str: '5e-324'});
                    break;
                case 'Number.MAX_VALUE':
                    assert.deepStrictEqual(actual, {bool: true, int: Number.MAX_SAFE_INTEGER, float: Number.MAX_VALUE, str: '1.7976931348623157e+308'});
                    break;
                case 'Number.MIN_SAFE_INTEGER':
                    assert.deepStrictEqual(actual, {bool: true, int: Number.MIN_SAFE_INTEGER, float: Number.MIN_SAFE_INTEGER, str: '-9007199254740991'});
                    break;
                case 'Number.MAX_SAFE_INTEGER':
                    assert.deepStrictEqual(actual, {bool: true, int: Number.MAX_SAFE_INTEGER, float: Number.MAX_SAFE_INTEGER, str: '9007199254740991'});
                    break;
                default:
                    // objects, arrays, functions, and symbols: truthy for bool, rejected to defaults everywhere else
                    assert.deepStrictEqual(actual, {bool: true, int: 0, float: 0, str: ''});
                    break;
                }
            });
        });
    });
    describe('should handle edge values • composite types', function () {
        // Composite types are never fed edge values elsewhere; here the claim is
        // only the library-wide one: data does not throw, and outputs are fixed points.
        const composites = {
            'array of int': {type: 'array', of: 'int'},
            'array of int, min=1': {type: 'array', of: 'int', min: 1},
            'tuple': {type: 'tuple', items: ['int', 'str']},
            'tags': {type: 'tags', options: ['foo', 'bar']},
            'obj': {a: 'int', b: {type: 'str', optional: true}},
            'union': {type: 'union', prop: 'kind', default: 'a', options: {a: {v: 'int'}, b: {v: 'str'}}},
        };
        Object.entries(composites).forEach(function ([name, expr]) {
            describe(name, function () {
                edge_values.forEach(function (item) {
                    it(item.label, function () {
                        const out = make(item.value, expr);
                        assert.deepStrictEqual(make(out, expr), out);
                    });
                });
            });
        });
    });
    describe('custom types', function () {
        it('custom type #1', function () {
            const actual = make(null, 'fps', {
                fps: {type: 'int', min: 1, max: 60},
                fps_limit: {type: 'int', min: 1, max: 60},
            });
            assert.deepStrictEqual(actual, 1);
        });
        it('custom type #2', function () {
            const actual = make(30, 'fps', {
                fps: {type: 'int', min: 1, max: 60},
                fps_limit: {type: 'int', min: 1, max: 60},
            });
            assert.deepStrictEqual(actual, 30);
        });
        it('alias to int', function () {
            const types = {
                int2: {type: 'int', min: 50},
                int3: {type: 'int2', min: 100},
                int4: {type: 'int3', max: 200},
            };
            assert.deepStrictEqual(make(null, 'int2', types), 50);
            assert.deepStrictEqual(make(null, 'int3', types), 100);
            assert.deepStrictEqual(make(1000, 'int4', types), 200);
        });
        it('alias to custom type', function () {
            const types = {
                person: function (input, expr) {
                    const prefix = make(expr.prefix, 'str');
                    return prefix + make(input, 'str');
                },
                person2: {type: 'person', prefix: '222'},
                person3: {type: 'person2', prefix: '333'},
            };
            assert.deepStrictEqual(make('ggg', 'person', types), 'ggg');
            assert.deepStrictEqual(make('ggg', 'person2', types), '222ggg');
            assert.deepStrictEqual(make('ggg', 'person3', types), '333ggg');
        });
        it('expr: function', function () {
            assert.deepStrictEqual(make('ggg', v => `[${v}]`), '[ggg]');
        });
        it('type: function', function () {
            const types = {custom: v => `[${v}]`};
            assert.deepStrictEqual(make('ggg', 'custom', types), '[ggg]');
        });
        it('{type: function}', function () {
            const types = {custom: {type: v => `[${v}]`}};
            assert.deepStrictEqual(make('ggg', 'custom', types), '[ggg]');
        });
    });
    describe('objects', function () {
        it('property: function', function () {
            const actual = make(null, {enabled: 'bool', foo: v => `[${v}]`});
            const expected = {enabled: false, foo: '[undefined]'};
            assert.deepStrictEqual(actual, expected);
        });
        it('edge case: union objects #1', function () {
            const types = {
                period: {
                    type: 'union',
                    prop: 'type',
                    default: 'today',
                    options: {
                        today: {value: 'null'},
                        current_week: {value: 'null'},
                        current_month: {value: 'null'},
                        yesterday: {value: 'null'},
                        last_24hours: {value: 'null'},
                        last_7days: {value: 'null'},
                        last_30days: {value: 'null'},
                        last_90days: {value: 'null'},
                        last_365days: {value: 'null'},
                        custom: {
                            value: {
                                begin: 'int',
                                end: {type: 'int', min: 500},
                            },
                        },
                    },
                },
            };
            // https://developers.google.com/drive/api/reference/rest/v3/about/get?apix_params=%7B%22fields%22%3A%22*%22%7D
            // https://developers.google.com/drive/api/reference/rest/v3/files/list?apix_params=%7B%22fields%22%3A%22*%22%7D
            assert.deepStrictEqual(make(null, 'period', types), {type: 'today', value: null});
            assert.deepStrictEqual(make({type: 'xxx'}, 'period', types), {type: 'today', value: null});
            assert.deepStrictEqual(make({type: 'today'}, 'period', types), {type: 'today', value: null});
            assert.deepStrictEqual(make({type: 'yesterday'}, 'period', types), {type: 'yesterday', value: null});
            assert.deepStrictEqual(make({type: 'custom', value: {begin: 100, end: 200}}, 'period', types), {type: 'custom', value: {begin: 100, end: 500}});
        });
        it('edge case: union objects', function () {
            const actual = make({type: 'banner'}, 'item', {
                url: {type: 'str', default: 'https://example.com/'},
                uint: {type: 'int', min: 0},
                item: {
                    type: 'union',
                    prop: 'type', // banner | image | video
                    options: {
                        banner: {
                            thumbnail_url: 'url',
                            page_url: 'url',
                            width: 'uint',
                            height: 'uint',
                        },
                        image: {
                            thumbnail_url: 'url',
                            width: 'uint',
                            height: 'uint',
                        },
                        video: {
                            thumbnail_url: 'url',
                            width: 'uint',
                            height: 'uint',
                            fps: 'fps',
                            bitrate: 'uint',
                            duration: 'float',
                        },
                    },
                },
            });
            const expected1 = {
                type: 'banner',
                thumbnail_url: 'https://example.com/',
                page_url: 'https://example.com/',
                width: 0,
                height: 0,
            };
            assert.deepStrictEqual(actual, expected1);
        });
        it('edge case: nullable properties (present but null)', function () {
            const types = {
                profile: {
                    name: 'str',
                    age: {type: 'int', nullable: true},
                },
            };
            assert.deepStrictEqual(make({name: 'x', age: null}, 'profile', types), {name: 'x', age: null});
            assert.deepStrictEqual(make({name: 'x', age: '35'}, 'profile', types), {name: 'x', age: 35});
        });
        it('edge case: optional properties (might be absent)', function () {
            const types = {
                error: {
                    message: 'str',
                    code: {type: 'int', optional: true},
                },
            };
            assert.deepStrictEqual(make({message: 'x'}, 'error', types), {message: 'x'});
            assert.deepStrictEqual(make({message: 'x', code: '5'}, 'error', types), {message: 'x', code: 5});
            // optional skips only absent (undefined) input; a present null still converts
            assert.deepStrictEqual(make({message: 'x', code: null}, 'error', types), {message: 'x', code: 0});
        });
        it('objects1', function () {
            const types = {
                person: {
                    company: 'company',
                    salary: {type: 'int', min: 0, nullable: true},
                    company2: {type: 'company', nullable: true}, // optional
                },
                company: {
                    name: 'str', // required
                    balance: {type: 'int', nullable: true},
                },
            };
            const actual = make({company2: {name: 'ggg'}}, 'person', types);
            const expected = {
                salary: null,
                company: {name: '', balance: null},
                company2: {name: 'ggg', balance: null},
            };
            assert.deepStrictEqual(actual, expected, 'basic object');
        });
        it('objects2', function () {
            const types = {
                movie: {
                    name: 'str',
                    url: {type: 'str', nullable: true},
                    year: {type: 'int', min: 1900, max: 2500, nullable: true},
                    genres: {type: 'array', of: 'str', nullable: true},
                    actors: {type: 'array', of: 'actor', min: 1},
                },
                actor: {
                    name: 'str',
                },
            };
            const input = {
                name: 'Ice Age',
                url: 'https://www.imdb.com/title/tt0268380/',
                year: '2002',
                genres: [
                    'Animation', 'Adventure', 'Comedy', 'Family',
                ],
                actors: [
                    {name: 'Manny the mammoth'},
                    {name: 'Sid the loquacious sloth'},
                    {name: 'Diego the sabre-toothed tiger'},
                ],
            };
            const expected = {
                url: 'https://www.imdb.com/title/tt0268380/',
                name: 'Ice Age',
                year: 2002,
                genres: [
                    'Animation', 'Adventure', 'Comedy', 'Family',
                ],
                actors: [
                    {name: 'Manny the mammoth'},
                    {name: 'Sid the loquacious sloth'},
                    {name: 'Diego the sabre-toothed tiger'},
                ],
            };
            const actual = make(input, 'movie', types);
            assert.deepStrictEqual(actual, expected);
        });
        it('delegate value creation to a function', function () {
            const types = {
                Custom: function (input) {
                    return {__delegated__: true, input};
                },
            };
            const actual = make({pub_id: 'banner1'}, 'Custom', types);
            assert.deepStrictEqual(actual, {__delegated__: true, input: {pub_id: 'banner1'}});
        });
        it('objects.dependable.hooks #1', function () {
            const types = {
                tmp: function (input) {
                    const out = make(input, {
                        fps: {type: 'int', min: 1, max: 60},
                        fps_limit: {type: 'int', min: 1, max: 60},
                    });
                    out.fps = Math.min(out.fps, out.fps_limit);
                    return out;
                },
            };
            assert.deepStrictEqual(make({fps: 30, fps_limit: 45}, 'tmp', types), {fps: 30, fps_limit: 45});
            assert.deepStrictEqual(make({fps: 50, fps_limit: 45}, 'tmp', types), {fps: 45, fps_limit: 45});
        });
        it('should return classes', function () {
            // - convert obsolete property to new property
            // - converting obsolete format to new format
            class Banner {
                constructor(input) {
                    Object.assign(this, make({uid: input.pub_id, ...input}, {
                        uid: 'str',
                        width: 'int',
                        height: 'int'
                    }));
                }
                publish() {
                    console.log('Publishing...');
                }
            }
            const types = {
                Banner: v => new Banner(v),
            };
            const actual = make({pub_id: 'banner1'}, 'Banner', types);
            assert.ok(actual instanceof Banner);
            assert.deepEqual(actual, {uid: 'banner1', width: 0, height: 0});
        });
    });
    describe('Real-world Scenarios • an array of tabs', function () {
        // - an array of tabs
        // - each tab must have a unique name
        // - only one tab can be active at a time
        // - at least one tab must be enabled
        it('each tab must have a unique name', function () {
            const types = {
                tab: {
                    name: 'str',
                    label: 'str',
                    active: 'bool',
                    disabled: 'bool',
                },
                tabs: {
                    type: 'array',
                    of: 'tab',
                    before: function (input) {
                        if (is_str(input)) {
                            return input.split(',').map(v => ({name: v, label: v}));
                        }
                        return input;
                    },
                    after: function (out) {
                        out = array_unique(out, v => v.name);
                        const i = Math.max(0, out.findIndex(v => v.active));
                        out.forEach((v, j) => v.active = (i === j));
                        return out;
                    },
                },
            };
            const actual = make('foo,bar,bar', 'tabs', types);
            const expected = [
                {name: 'foo', label: 'foo', active: true, disabled: false},
                {name: 'bar', label: 'bar', active: false, disabled: false},
            ];
            assert.deepStrictEqual(actual, expected);
        });
    });
    describe('Real-world Scenarios • Migrate to new [uid] property from old [pub_id]', function () {
        it('pub_id -> uid', function () {
            const actual = make({pub_id: 'banner_1'}, {
                type: 'obj',
                props: {
                    uid: {type: 'str'},
                    title: {type: 'str', nullable: true},
                    width: {type: 'int', min: 0},
                    height: {type: 'int', min: 0},
                },
                before: function (input) {
                    return {uid: input?.pub_id, ...input};
                },
            });
            const expected = {uid: 'banner_1', title: null, width: 0, height: 0};
            assert.deepStrictEqual(actual, expected);
        });
    });
    describe('some random scenarios', function () {
        let next_uid = 1;
        const types = {
            // {type: 'uid', prefix: 'banner_'}
            uid: function (value, expr, types) {
                if (typeof value === 'string' && value.trim()) {
                    return value;
                }
                const prefix = make(expr.prefix, 'str');
                return `${prefix}a${next_uid++}`;
            },
        };
        it('uid • generate new uid only when necessary', function () {
            next_uid = 1;
            assert.deepStrictEqual(make(null, 'uid', types), 'a1');
            assert.deepStrictEqual(make(null, 'uid', types), 'a2');
            assert.deepStrictEqual(make('ggg', 'uid', types), 'ggg');
            assert.deepStrictEqual(make(null, 'uid', types), 'a3');
            assert.deepStrictEqual(make(null, {type: 'uid', prefix: 'usr_'}, types), 'usr_a4');
        });
        it('{first, last} -> name', function () {
            next_uid = 1;
            const actual = make({pub_id: 'user_1', first: 'Jack', last: 'White'}, 'User', {
                ...types,
                User: {
                    type: 'obj',
                    transform: function (v) {
                        return {
                            ...v,
                            uid: v.uid ?? v.pub_id,
                            name: [v.first, v.last].filter(v => v).join(' '),
                        };
                    },
                    props: {
                        uid: {type: 'uid', prefix: 'usr_'},
                        name: {type: 'str', nullable: true},
                    },
                },
            });
            const expected = {uid: 'user_1', name: 'Jack White'};
            assert.deepStrictEqual(actual, expected);
        });
        it('name -> {first, last}', function () {
            next_uid = 1;
            const actual = make({pub_id: 'user_1', name: 'Jack White'}, 'User', {
                ...types,
                User: {
                    type: 'obj',
                    transform: function (v) {
                        const [first, last] = safe_str(v?.name).split(' ');
                        return {
                            ...v,
                            uid: v.uid ?? v.pub_id,
                            first,
                            last,
                        };
                    },
                    props: {
                        uid: {type: 'uid', prefix: 'usr_'},
                        first: {type: 'str', nullable: true},
                        last: {type: 'str', nullable: true},
                    },
                },
            });
            const expected = {uid: 'user_1', first: 'Jack', last: 'White'};
            assert.deepStrictEqual(actual, expected);
        });
        it('weekday', function () {
            const actual = make('Sat', {type: 'enum', options: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']});
            const expected = 'Sat';
            assert.deepStrictEqual(actual, expected);
        });
        it('weekdays', function () {
            const types = {
                weekdays: function (input, expr, types) {
                    const tmp = make(input, {type: 'array', of: 'str'});
                    const allowed = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
                    return array_unique(tmp.filter(v => allowed.includes(v)));
                },
            };
            const actual = make(['Thu', 'Sat', 'gg'], 'weekdays', types);
            const expected = ['Thu', 'Sat'];
            assert.deepStrictEqual(actual, expected);
        });
        it('tags', function () {
            const actual = make(['Sat', 'Thu', 'gg'], {type: 'tags', options: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']});
            const expected = ['Sat', 'Thu'];
            assert.deepStrictEqual(actual, expected);
        });
        it('weekdays-map', function () {
            const types = {
                weekdays: {
                    Mon: 'bool',
                    Tue: 'bool',
                    Wed: 'bool',
                    Thu: 'bool',
                    Fri: 'bool',
                    Sat: 'bool',
                    Sun: 'bool',
                },
            };
            const actual = make({Thu: 1, Sat: 1, ggg: 1}, 'weekdays', types);
            const expected = {Mon: false, Tue: false, Wed: false, Thu: true, Fri: false, Sat: true, Sun: false};
            assert.deepStrictEqual(actual, expected);
        });
        it('union types', function () {
            // https://medium.com/hoppinger/type-driven-development-for-single-page-applications-bf8ee98d48e2
            // type ApiResult<a> =
            //   | { kind: 'success', value: a }
            //   | { kind: 'not-found' }
            //   | { kind: 'unauthorized' }
            //   | { kind: 'error', error?: Error }
            const types = {
                error: {
                    message: 'str',
                },
                response: {
                    type: 'union',
                    prop: 'kind',
                    options: {
                        error: 'error',
                        success: {
                            value: 'any',
                        },
                        'not-found': {},
                        'unauthorized': {},
                    },
                }
            };
            assert.deepStrictEqual(make({kind: 'error', message: 'ggg'}, 'response', types), {kind: 'error', message: 'ggg'});
            assert.deepStrictEqual(make({kind: 'success', value: 1}, 'response', types), {kind: 'success', value: 1});
            assert.deepStrictEqual(make({kind: 'success', value: {a: 1, b: 2, c: 3}}, 'response', types), {kind: 'success', value: {a: 1, b: 2, c: 3}});
            assert.deepStrictEqual(make({kind: 'not-found'}, 'response', types), {kind: 'not-found'});
            assert.deepStrictEqual(make({kind: 'unauthorized'}, 'response', types), {kind: 'unauthorized'});
        });
        it('optional fields', function () {
            const types = {
                error: {
                    message: 'str',
                    stack: {type: 'array', of: 'str', optional: true},
                },
            };
            assert.deepStrictEqual(make({message: 'ggg'}, 'error', types), {message: 'ggg'});
            assert.deepStrictEqual(make({message: 'ggg', stack: [111, '222']}, 'error', types), {message: 'ggg', stack: ['111', '222']});
        });
        it('enum transform: was - on,off; now - enabled,disabled', function () {
            const types = {
                switch: {type: 'enum', transform: {off: 'disabled', on: 'enabled'}, options: ['disabled', 'enabled']},
            };
            assert.deepStrictEqual(make(null, 'switch', types), 'disabled');
            assert.deepStrictEqual(make('off', 'switch', types), 'disabled');
            assert.deepStrictEqual(make('on', 'switch', types), 'enabled');
            assert.deepStrictEqual(make('enabled', 'switch', types), 'enabled');
        });
        it('array of exact 3 members', function () {
            const types = {
                in: {type: 'enum', options: ['none', 'in1', 'in2', 'in3', 'in4']},
                stay: {type: 'enum', options: ['none', 'stay1', 'stay2', 'stay3']},
                out: {type: 'enum', options: ['none', 'out1', 'out2', 'out3']},
                transitions: function (input, expr, types) {
                    const [a, b, c] = make(input, 'array');
                    return [make(a, 'in', types), make(b, 'stay', types), make(c, 'out', types)];
                },
            };
            assert.deepStrictEqual(make(null, 'transitions', types), ['none', 'none', 'none']);
        });
        it('array of exact 3 members (using tuples)', function () {
            const types = {
                in: {type: 'enum', options: ['none', 'in1', 'in2', 'in3', 'in4']},
                stay: {type: 'enum', options: ['none', 'stay1', 'stay2', 'stay3']},
                out: {type: 'enum', options: ['none', 'out1', 'out2', 'out3']},
                transitions: {type: 'tuple', items: ['in', 'stay', 'out']},
            };
            assert.deepStrictEqual(make(null, 'transitions', types), ['none', 'none', 'none']);
            assert.deepStrictEqual(make([null, 'stay2', 'out5'], 'transitions', types), ['none', 'stay2', 'none']);
        });
        it('union: string or number', function () {
            const types = {
                str_num: function (input) {
                    if (is_num(input)) {
                        return make(input, 'float');
                    }
                    return make(input, 'str');
                },
            };
            assert.deepStrictEqual(make(null, 'str_num', types), '');
            assert.deepStrictEqual(make('555', 'str_num', types), '555');
            assert.deepStrictEqual(make(555, 'str_num', types), 555);
            assert.deepStrictEqual(make(NaN, 'str_num', types), '');
        });
        it('px', function () {
            const types = {
                px: function (input) {
                    const tmp = make(input, 'int');
                    return tmp ? `${tmp}px` : '0';
                },
                position: {
                    top: 'px',
                    left: 'px',
                },
            };
            assert.deepStrictEqual(make(null, 'px', types), '0');
            assert.deepStrictEqual(make(5, 'px', types), '5px');
            assert.deepStrictEqual(make({top: 5, left: 0}, 'position', types), {top: '5px', left: '0'});
        });
        it('array of 3 Banner: should return an array of 3 different banenrs', function () {
            let next_uid = 1;
            const types = {
                // {type: 'uid', prefix: 'banner_'}
                uid: function (input, expr, types) {
                    if (typeof input === 'string' && input.trim()) {
                        return input;
                    }
                    const prefix = make(expr.prefix, 'str');
                    return `${prefix}a${next_uid++}`;
                },
                Banner: {
                    uid: {type: 'uid', prefix: 'banner_'},
                },
            };
            const expected = [{uid: 'banner_a1'}, {uid: 'banner_a2'}, {uid: 'banner_a3'}];
            assert.deepStrictEqual(make(null, {type: 'array', of: 'Banner', min: 3}, types), expected);
        });
        it('array of 2 Banner, min=4: should return an array of 4 different banners', function () {
            let next_uid = 1;
            const types = {
                // {type: 'uid', prefix: 'banner_'}
                uid: function (input, expr, types) {
                    if (typeof input === 'string' && input.trim()) {
                        return input;
                    }
                    const prefix = make(expr.prefix, 'str');
                    return `${prefix}a${next_uid++}`;
                },
                Banner: {
                    uid: {type: 'uid', prefix: 'banner_'},
                },
            };
            const expected = [{uid: 'a'}, {uid: 'b'}, {uid: 'banner_a1'}, {uid: 'banner_a2'}];
            assert.deepStrictEqual(make([{uid: 'a'}, {uid: 'b'}], {type: 'array', of: 'Banner', min: 4}, types), expected);
        });
    });
});

function array_unique(values, fn = v => v)
{
    const set = new Set();
    return values.filter(function (item) {
        const token = fn(item);
        if (set.has(token)) {
            return false;
        }
        set.add(token);
        return true;
    });
}
