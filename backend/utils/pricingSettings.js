'use strict';

// SYS-25: validation + normalization for the lifetime pricing settings shared by the
// admin Settings save route and the public /api/settings/pricing endpoint.

const DEFAULT_ORIGINAL = 49;
const DEFAULT_LABEL = 'Limited Time Offer';
const MAX_LABEL = 60;

function parsePositive(value) {
    if (value === undefined || value === null || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : null;
}

// Plain text only for marketing display: no HTML, no control characters, collapsed
// whitespace, capped length. Empty falls back to the default label.
function cleanDiscountLabel(raw) {
    if (raw === undefined || raw === null) return DEFAULT_LABEL;
    const text = String(raw)
        .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_LABEL);
    return text || DEFAULT_LABEL;
}

// Validate an admin update (patch semantics) against currently stored values.
// Returns normalized values for the pricing keys present in `updates`.
// Throws Error with a clear message for invalid combinations.
function validatePricingUpdate(updates, current = {}) {
    const out = {};
    const has = (k) => Object.prototype.hasOwnProperty.call(updates, k);

    let original = null;
    if (has('pricing_lifetime_original')) {
        const raw = updates.pricing_lifetime_original;
        if (raw !== '' && raw !== null && raw !== undefined) {
            original = parsePositive(raw);
            if (original == null) throw new Error('Original price must be a number greater than 0.');
            out.pricing_lifetime_original = String(original);
        } else {
            out.pricing_lifetime_original = '';
        }
    }
    if (original == null) original = parsePositive(current.pricing_lifetime_original) ?? DEFAULT_ORIGINAL;

    if (has('pricing_lifetime_discounted')) {
        const raw = updates.pricing_lifetime_discounted;
        if (raw !== '' && raw !== null && raw !== undefined) {
            const discounted = parsePositive(raw);
            if (discounted == null) throw new Error('Discounted price must be a number greater than 0.');
            if (!(discounted < original)) {
                throw new Error(`Discounted price must be lower than the original price (${original}) so the offer is a real discount. Leave it blank for no discount.`);
            }
            out.pricing_lifetime_discounted = String(discounted);
        } else {
            out.pricing_lifetime_discounted = '';
        }
    }

    if (has('pricing_discount_label')) {
        const raw = updates.pricing_discount_label;
        const text = raw == null ? '' : String(raw);
        if (/[\u0000-\u001f\u007f<>]/.test(text)) {
            throw new Error('Discount label must be plain text without HTML or control characters.');
        }
        const collapsed = text.replace(/\s+/g, ' ').trim();
        if (collapsed.length > MAX_LABEL) {
            throw new Error(`Discount label must be ${MAX_LABEL} characters or fewer.`);
        }
        out.pricing_discount_label = collapsed;
    }
    return out;
}

// Public/display resolution: only valid discounts are ever exposed; the label is
// always sanitized even if an older stored row contains markup/control characters.
function resolvePricing(map = {}) {
    const original = parsePositive(map.pricing_lifetime_original) ?? DEFAULT_ORIGINAL;
    const discountedNum = parsePositive(map.pricing_lifetime_discounted);
    const discounted = discountedNum != null && discountedNum < original ? discountedNum : null;
    const displayPrice = discounted ?? original;
    return {
        lifetime: {
            original,
            discounted,
            displayPrice,
            discountPct: discounted != null ? Math.round(((original - discounted) / original) * 100) : null,
        },
        discountLabel: cleanDiscountLabel(map.pricing_discount_label),
    };
}

module.exports = {
    DEFAULT_ORIGINAL, DEFAULT_LABEL, MAX_LABEL,
    cleanDiscountLabel, validatePricingUpdate, resolvePricing,
};
