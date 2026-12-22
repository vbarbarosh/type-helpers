const assert = require('assert');
const edge_values = require('./edge_values');
const safe_int = require('./safe_int');
const {describe, it} = require('node:test');

// https://exploringjs.com/impatient-js/ch_numbers.html#converting-to-number
//     https://exploringjs.com/js/book/ch_numbers.html#converting-to-number
// https://flaviocopes.com/how-to-convert-string-to-number-javascript/

const empty_value = Symbol('empty_value for safe_int');

describe('safe_int', function () {
    it('should accept no args', function () {
        assert.strictEqual(safe_int(), 0);
    });
    it('should return the empty_value for null, undefined, or NaN', function () {
        assert.strictEqual(safe_int(null, empty_value), empty_value);
        assert.strictEqual(safe_int(undefined, empty_value), empty_value);
        assert.strictEqual(safe_int(NaN, empty_value), empty_value);
    });
    describe('should handle edge values', function () {
        edge_values.forEach(function (item) {
            it(item.label, function () {
                switch (item.label) {
                case "''":
                case "'0'":
                case "' '":
                case "'\\ufeff'":
                case 'false':
                case '0':
                case '0n':
                case '1e-100':
                case '-0':
                case 'Number.MIN_VALUE':
                case '0.49':
                case '0.50':
                case '0.51':
                case '-0.49':
                case '-0.50':
                case '-0.51':
                case '0.1 + 0.2':
                    assert.strictEqual(safe_int(item.value, empty_value), 0);
                    break;
                case 'true':
                    assert.strictEqual(safe_int(item.value, empty_value), 1);
                    break;
                case "'123'":
                    assert.strictEqual(safe_int(item.value, empty_value), 123);
                    break;
                case "'15.99'":
                    assert.strictEqual(safe_int(item.value, empty_value), 15);
                    break;
                case "' 42 '":
                    assert.strictEqual(safe_int(item.value, empty_value), 42);
                    break;
                case "'1e3'":
                    assert.strictEqual(safe_int(item.value, empty_value), 1000);
                    break;
                case "'0x1F'":
                    assert.strictEqual(safe_int(item.value, empty_value), 31);
                    break;
                case '1e100':
                case '10n**100n':
                case 'Infinity':
                case "'Infinity'":
                case 'Number.MAX_VALUE':
                case 'Number.MAX_SAFE_INTEGER':
                case 'Number.POSITIVE_INFINITY':
                    assert.strictEqual(safe_int(item.value, empty_value), Number.MAX_SAFE_INTEGER);
                    break;
                case '-(10n**100n)':
                case '-Infinity':
                case 'Number.MIN_SAFE_INTEGER':
                case 'Number.NEGATIVE_INFINITY':
                    assert.strictEqual(safe_int(item.value, empty_value), Number.MIN_SAFE_INTEGER);
                    break;
                default:
                    assert.strictEqual(safe_int(item.value, empty_value), empty_value);
                    break;
                }
            });
        });
    });
    describe('basic usage', function () {
        it('should convert -0 to 0', function () {
            assert.strictEqual(safe_int(-0), 0);
        });
        it('should convert NaN to 0', function () {
            assert.strictEqual(safe_int(NaN), 0);
        });
        it('should convert -Infinity to MIN_SAFE_INTEGER', function () {
            assert.strictEqual(safe_int(-Infinity), Number.MIN_SAFE_INTEGER);
        });
        it('should convert +Infinity to MAX_SAFE_INTEGER', function () {
            assert.strictEqual(safe_int(Infinity), Number.MAX_SAFE_INTEGER);
        });
        it('should convert Number.MIN_VALUE to 0', function () {
            assert.strictEqual(safe_int(Number.MIN_VALUE), 0);
        });
        it('should convert -Number.MIN_VALUE to 0', function () {
            assert.strictEqual(safe_int(-Number.MIN_VALUE), 0);
        });
        it('should convert Number.MAX_VALUE to MAX_SAFE_INTEGER', function () {
            assert.strictEqual(safe_int(Number.MAX_VALUE), Number.MAX_SAFE_INTEGER);
        });
        it('should convert -Number.MAX_VALUE to Number.MIN_SAFE_INTEGER', function () {
            assert.strictEqual(safe_int(-Number.MAX_VALUE), Number.MIN_SAFE_INTEGER);
        });
        it('should truncate fractional values', function () {
            assert.strictEqual(safe_int(-1), -1);
            assert.strictEqual(safe_int(-0.1), 0);
            assert.strictEqual(safe_int(-0), 0);
            assert.strictEqual(safe_int(0.1), 0);
            assert.strictEqual(safe_int(4.49), 4);
            assert.strictEqual(safe_int(4.50), 4);
            assert.strictEqual(safe_int(4.55), 4);
        });
        it('should handle strings that can be converted to numbers', function () {
            assert.strictEqual(safe_int(''), 0);
            assert.strictEqual(safe_int('0'), 0);
            assert.strictEqual(safe_int('-0'), 0);
            assert.strictEqual(safe_int('123'), 123);
            assert.strictEqual(safe_int('123.456'), 123);
            assert.strictEqual(safe_int('  -789  '), -789);
        });
        it('should respect input value when empty_value was set', function () {
            assert.strictEqual(safe_int(0, empty_value), 0);
            assert.strictEqual(safe_int(0.1, empty_value), 0);
            assert.strictEqual(safe_int(0.5, empty_value), 0);
            assert.strictEqual(safe_int(0.55, empty_value), 0);
            assert.strictEqual(safe_int(-0, empty_value), 0);
            assert.strictEqual(safe_int(-0.1, empty_value), 0);
            assert.strictEqual(safe_int(-0.5, empty_value), 0);
            assert.strictEqual(safe_int(-0.51, empty_value), 0);
            assert.strictEqual(safe_int(-0.55, empty_value), 0);
            assert.strictEqual(safe_int(Number.MIN_VALUE, empty_value), 0);
            assert.strictEqual(safe_int(Number.MIN_SAFE_INTEGER, empty_value), Number.MIN_SAFE_INTEGER);
        });
    });
    describe('min and max', function () {
        it('should clamp into [min, max]', function () {
            assert.strictEqual(safe_int(5, 0, 0, 10), 5);
            assert.strictEqual(safe_int(-5, 0, 0, 10), 0);
            assert.strictEqual(safe_int(50, 0, 0, 10), 10);
            assert.strictEqual(safe_int(50n, 0, 0, 10), 10);
            assert.strictEqual(safe_int(7, 0, 7, 7), 7);
        });
        it('should return the empty_value as is, outside the range too', function () {
            assert.strictEqual(safe_int(null, -1, 0, 10), -1);
            assert.strictEqual(safe_int('abc', empty_value, 0, 10), empty_value);
        });
        it('should ignore a bound that is not a number', function () {
            [NaN, null, undefined, {}, [], [5], 'abc', Symbol('q'), () => 5].forEach(function (junk) {
                assert.strictEqual(safe_int(5, 0, junk, 10), 5);
                assert.strictEqual(safe_int(-5, 0, junk, 10), -5);
                assert.strictEqual(safe_int(50, 0, 0, junk), 50);
                assert.strictEqual(safe_int(5, 0, junk, junk), 5);
            });
        });
        it('should convert a bound the way it converts the input', function () {
            assert.strictEqual(safe_int(50, 0, '0', '10'), 10);
            assert.strictEqual(safe_int(-50, 0, '0', '10'), 0);
            assert.strictEqual(safe_int(50, 0, 0n, 10n), 10);
            assert.strictEqual(safe_int(9, 0, 0, 5.5), 5);
            assert.strictEqual(safe_int(-9, 0, -5.5, 0), -5);
        });
        it('should round a fractional bound into the range, never out of it', function () {
            assert.strictEqual(safe_int(0, 0, 1.5, 9), 2);
            assert.strictEqual(safe_int(0, 0, -9, -1.5), -2);
            assert.strictEqual(safe_int(0, 0, '1.5', 9), 2);
            assert.ok(Object.is(safe_int(-9, 0, -0.5, 9), 0));
        });
        it('should never return -0 or NaN, whatever the bounds', function () {
            assert.ok(Object.is(safe_int(-1, 0, -0, 5), 0));
            assert.ok(Object.is(safe_int(1, 0, -5, -0), 0));
            assert.ok(Object.is(safe_int(-0, 0, -0, -0), 0));
            edge_values.forEach(function (min) {
                edge_values.forEach(function (max) {
                    const out = safe_int(5, 0, min.value, max.value);
                    const label = `min=${min.label} max=${max.label}`;
                    assert.ok(typeof out === 'number' && !Number.isNaN(out) && !Object.is(out, -0), label);
                    assert.ok(Number.isInteger(out) || !Number.isFinite(out), label);
                });
            });
        });
        it('should let min win when it exceeds max, and take infinite bounds as given', function () {
            assert.strictEqual(safe_int(5, 0, 10, 0), 10);
            assert.strictEqual(safe_int(1e308, 0, -Infinity, Infinity), 1e308);
            assert.strictEqual(safe_int(-1e308, 0, -Infinity, Infinity), -1e308);
        });
    });
});
