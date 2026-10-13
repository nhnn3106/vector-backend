"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.packageDefaultsOf = packageDefaultsOf;
exports.packageDefaultProblems = packageDefaultProblems;
exports.numbersMentioned = numbersMentioned;
exports.unconfirmedPackageValues = unconfirmedPackageValues;
exports.confirmedPackageDefaults = confirmedPackageDefaults;
const order_import_1 = require("./order-import");
const NUMBER_FIELDS = ['quantity', 'weightKg', 'lengthCm', 'widthCm', 'heightCm'];
const toNumber = (value) => {
    if (value === undefined || value === null || value === '')
        return undefined;
    const parsed = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : NaN;
};
function packageDefaultsOf(raw) {
    if (!raw || typeof raw !== 'object')
        return undefined;
    const input = raw;
    const pkg = {};
    for (const field of NUMBER_FIELDS) {
        const value = toNumber(input[field]);
        if (value !== undefined)
            pkg[field] = value;
    }
    if (typeof input.itemName === 'string' && input.itemName.trim())
        pkg.itemName = input.itemName.trim();
    return Object.keys(pkg).length ? pkg : undefined;
}
function packageDefaultProblems(pkg) {
    const problems = [];
    if (pkg.quantity !== undefined && (!Number.isInteger(pkg.quantity) || pkg.quantity < 1 || pkg.quantity > order_import_1.MAX_QUANTITY_PER_ITEM)) {
        problems.push(`Số kiện chung phải là số nguyên 1–${order_import_1.MAX_QUANTITY_PER_ITEM}.`);
    }
    if (pkg.weightKg !== undefined && (!Number.isFinite(pkg.weightKg) || pkg.weightKg < 0.1)) {
        problems.push('Cân nặng mỗi kiện chung tối thiểu 0,1 kg.');
    }
    const dimensions = [pkg.lengthCm, pkg.widthCm, pkg.heightCm];
    const given = dimensions.filter((value) => value !== undefined);
    if (given.length > 0 && given.length < 3) {
        problems.push('Kích thước chung phải đủ Dài × Rộng × Cao (cm).');
    }
    else if (given.some((value) => !Number.isInteger(value) || value < 1)) {
        problems.push('Dài/Rộng/Cao chung phải là số nguyên (cm) từ 1.');
    }
    if (pkg.itemName !== undefined && pkg.itemName.length > 100)
        problems.push('Tên hàng chung dài quá 100 ký tự.');
    return problems;
}
const WORD_NUMBERS = {
    mot: 1, hai: 2, ba: 3, bon: 4, tu: 4, nam: 5, sau: 6, bay: 7, tam: 8, chin: 9, muoi: 10,
};
function numbersMentioned(texts) {
    const found = new Set();
    for (const text of texts) {
        const folded = (0, order_import_1.foldVietnamese)(text ?? '');
        for (const match of folded.matchAll(/\d+(?:[.,]\d+)?/g)) {
            found.add(Number(match[0].replace(',', '.')));
        }
        for (const word of folded.split(/[^a-z]+/)) {
            if (WORD_NUMBERS[word] !== undefined)
                found.add(WORD_NUMBERS[word]);
        }
    }
    return found;
}
const LABELS = {
    quantity: 'số kiện',
    weightKg: 'cân nặng',
    lengthCm: 'chiều dài',
    widthCm: 'chiều rộng',
    heightCm: 'chiều cao',
};
function unconfirmedPackageValues(pkg, userTexts) {
    const numbers = numbersMentioned(userTexts);
    const said = (value) => numbers.has(value);
    const unconfirmed = [];
    for (const field of NUMBER_FIELDS) {
        const value = pkg[field];
        if (value === undefined)
            continue;
        const ok = said(value) || (field === 'weightKg' && said(Math.round(value * 1000)));
        if (!ok)
            unconfirmed.push(`${LABELS[field]} ${value}`);
    }
    if (pkg.itemName) {
        const wanted = (0, order_import_1.foldVietnamese)(pkg.itemName);
        if (!userTexts.some((text) => (0, order_import_1.foldVietnamese)(text ?? '').includes(wanted)))
            unconfirmed.push(`tên hàng "${pkg.itemName}"`);
    }
    return unconfirmed;
}
function confirmedPackageDefaults(pkg, userTexts) {
    const kept = {};
    const dropped = [];
    for (const field of NUMBER_FIELDS) {
        if (pkg[field] === undefined)
            continue;
        const [problem] = unconfirmedPackageValues({ [field]: pkg[field] }, userTexts);
        if (problem)
            dropped.push(problem);
        else
            kept[field] = pkg[field];
    }
    if (kept.lengthCm === undefined || kept.widthCm === undefined || kept.heightCm === undefined) {
        delete kept.lengthCm;
        delete kept.widthCm;
        delete kept.heightCm;
    }
    if (pkg.itemName) {
        const [problem] = unconfirmedPackageValues({ itemName: pkg.itemName }, userTexts);
        if (problem)
            dropped.push(problem);
        else
            kept.itemName = pkg.itemName;
    }
    return { pkg: Object.keys(kept).length ? kept : undefined, dropped };
}
