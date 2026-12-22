const assert = require('assert');
const edge_values = require('./edge_values');
const safe_float = require('./safe_float');
const {describe, it} = require('node:test');

const empty_value = Symbol('empty_value for safe_float');

describe('safe_float', function () {
    it('should accept no args', function () {
        assert.strictEqual(safe_float(), 0);
    });
    it('should return the empty_value for null, undefined, or NaN', function () {
        assert.strictEqual(safe_float(null, empty_value), empty_value);
        assert.strictEqual(safe_float(undefined, empty_value), empty_value);
        assert.strictEqual(safe_float(NaN, empty_value), empty_value);
    });
    describe('should handle edge values', function () {
        edge_values.forEach(function (item) {
            it(item.label, function () {
                switch (item.label) {
                case 'null':
                case 'undefined':
                case 'NaN':
                    assert.strictEqual(safe_float(item.value, empty_value), empty_value);
                    break;
                case "''":
                case "'0'":
                case "' '":
                case "'\\ufeff'":
                case 'false':
                case '0':
                case '-0':
                case '0n':
                    assert.strictEqual(safe_float(item.value, empty_value), 0);
                    break;
                case '0.49':
                case '0.50':
                case '0.51':
                case '-0.49':
                case '-0.50':
                case '-0.51':
                case '0.1 + 0.2':
                case '1e100':
                case '1e-100':
                case 'Number.MIN_VALUE':
                case 'Number.MAX_VALUE':
                case 'Number.MIN_SAFE_INTEGER':
                case 'Number.MAX_SAFE_INTEGER':
                    assert.strictEqual(safe_float(item.value, empty_value), item.value);
                    break;
                case '10n**100n':
                    assert.strictEqual(safe_float(item.value, empty_value), 1e100);
                    break;
                case '-(10n**100n)':
                    assert.strictEqual(safe_float(item.value, empty_value), -1e100);
                    break;
                case 'true':
                    assert.strictEqual(safe_float(item.value, empty_value), 1);
                    break;
                case "'123'":
                    assert.strictEqual(safe_float(item.value, empty_value), 123);
                    break;
                case "'15.99'":
                    assert.strictEqual(safe_float(item.value, empty_value), 15.99);
                    break;
                case "' 42 '":
                    assert.strictEqual(safe_float(item.value, empty_value), 42);
                    break;
                case "'1e3'":
                    assert.strictEqual(safe_float(item.value, empty_value), 1000);
                    break;
                case "'0x1F'":
                    assert.strictEqual(safe_float(item.value, empty_value), 31);
                    break;
                case 'Infinity':
                case "'Infinity'":
                case 'Number.POSITIVE_INFINITY':
                    assert.strictEqual(safe_float(item.value, empty_value), Number.MAX_VALUE);
                    break;
                case '-Infinity':
                case 'Number.NEGATIVE_INFINITY':
                    assert.strictEqual(safe_float(item.value, empty_value), -Number.MAX_VALUE);
                    break;
                default:
                    assert.strictEqual(safe_float(item.value, empty_value), empty_value);
                    break;
                }
            });
        });
    });
    describe('min and max', function () {
        it('should clamp into [min, max]', function () {
            assert.strictEqual(safe_float(5, 0, 0, 10), 5);
            assert.strictEqual(safe_float(-5, 0, 0, 10), 0);
            assert.strictEqual(safe_float(50, 0, 0, 10), 10);
            assert.strictEqual(safe_float(50n, 0, 0, 10), 10);
            assert.strictEqual(safe_float(7, 0, 7, 7), 7);
        });
        it('should return the empty_value as is, outside the range too', function () {
            assert.strictEqual(safe_float(null, -1, 0, 10), -1);
            assert.strictEqual(safe_float('abc', empty_value, 0, 10), empty_value);
        });
        it('should ignore a bound that is not a number', function () {
            [NaN, null, undefined, {}, [], [5], 'abc', Symbol('q'), () => 5].forEach(function (junk) {
                assert.strictEqual(safe_float(5, 0, junk, 10), 5);
                assert.strictEqual(safe_float(-5, 0, junk, 10), -5);
                assert.strictEqual(safe_float(50, 0, 0, junk), 50);
                assert.strictEqual(safe_float(5, 0, junk, junk), 5);
            });
        });
        it('should convert a bound the way it converts the input', function () {
            assert.strictEqual(safe_float(50, 0, '0', '10'), 10);
            assert.strictEqual(safe_float(-50, 0, '0', '10'), 0);
            assert.strictEqual(safe_float(50, 0, 0n, 10n), 10);
            assert.strictEqual(safe_float(9, 0, 0, 5.5), 5.5);
            assert.strictEqual(safe_float(-9, 0, -5.5, 0), -5.5);
        });
        it('should never return -0 or NaN, whatever the bounds', function () {
            assert.ok(Object.is(safe_float(-1, 0, -0, 5), 0));
            assert.ok(Object.is(safe_float(1, 0, -5, -0), 0));
            assert.ok(Object.is(safe_float(-0, 0, -0, -0), 0));
            edge_values.forEach(function (min) {
                edge_values.forEach(function (max) {
                    const out = safe_float(5, 0, min.value, max.value);
                    const label = `min=${min.label} max=${max.label}`;
                    assert.ok(typeof out === 'number' && !Number.isNaN(out) && !Object.is(out, -0), label);
                });
            });
        });
        it('should let min win when it exceeds max, and take infinite bounds as given', function () {
            assert.strictEqual(safe_float(5, 0, 10, 0), 10);
            assert.strictEqual(safe_float(1e308, 0, -Infinity, Infinity), 1e308);
            assert.strictEqual(safe_float(-1e308, 0, -Infinity, Infinity), -1e308);
        });
    });
});
