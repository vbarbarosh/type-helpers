const is_array = require('./is_array');

function safe_float(input, empty_value = 0, min = -Number.MAX_VALUE, max = Number.MAX_VALUE)
{
    const tmp = to_float(input);
    if (tmp === null) {
        return empty_value;
    }
    // A bound is trusted no more than the input: one that is not a number is ignored.
    // When min exceeds max, min wins.
    return Math.max(to_float(min) ?? -Number.MAX_VALUE, Math.min(to_float(max) ?? Number.MAX_VALUE, tmp));
}

// A number made from [input], or null when there is none in it
function to_float(input)
{
    if (input === null || input === undefined || Number.isNaN(input)) {
        return null;
    }

    switch (typeof input) {
    case 'bigint':
        return Number(input);
    case 'object':
    case 'symbol':
    case 'function':
        return null;
    }

    const tmp = input*1;
    if (Number.isNaN(tmp)) {
        return null;
    }

    // ||0 to convert -0 to 0
    return tmp||0;
}

module.exports = safe_float;
