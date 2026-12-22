// Returning empty_value as is will allow the following:
//     safe_int(v.width, null, 0, 4096)
//
function safe_int(input, empty_value = 0, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER)
{
    const tmp = to_int(input, Math.trunc);
    if (tmp === null) {
        return empty_value;
    }
    // A bound is trusted no more than the input: one that is not a number is ignored,
    // a fraction is rounded into the range (1.5 as min is 2). When min exceeds max, min wins.
    return Math.max(to_int(min, Math.ceil) ?? Number.MIN_SAFE_INTEGER, Math.min(to_int(max, Math.floor) ?? Number.MAX_SAFE_INTEGER, tmp));
}

// An integer made from [input], or null when there is none in it
function to_int(input, round)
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

    const tmp = round(input*1);
    if (Number.isNaN(tmp)) {
        return null;
    }

    // ||0 to convert -0 to 0
    return tmp||0;
}

module.exports = safe_int;
