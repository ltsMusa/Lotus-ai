import { test } from "node:test";
import assert from "node:assert/strict";

import { moveIndex, typeahead, placeMenu } from "../js/selectPolicy.js";

const item = (label, extra = {}) => ({ label, ...extra });

const list = [item("Otomatik"), item("Doğal"), item("Daha samimi"), item("Daha ciddi"), item("Hep Türkçe")];

test("arrows move one step and do not wrap", () => {

    assert.equal(moveIndex(list, 0, "ArrowDown"), 1);
    assert.equal(moveIndex(list, 4, "ArrowDown"), 4);
    assert.equal(moveIndex(list, 0, "ArrowUp"), 0);
    assert.equal(moveIndex(list, 3, "ArrowUp"), 2);
});

test("from nothing, ArrowDown lands on the first and ArrowUp on the last item", () => {

    assert.equal(moveIndex(list, -1, "ArrowDown"), 0);
    assert.equal(moveIndex(list, -1, "ArrowUp"), 4);
});

test("Home and End jump to the ends", () => {

    assert.equal(moveIndex(list, 2, "Home"), 0);
    assert.equal(moveIndex(list, 2, "End"), 4);
});

test("headers and disabled items are skipped", () => {

    const items = [item("Grup", { header: true }), item("A"), item("B", { disabled: true }), item("C"), item("Grup 2", { header: true }), item("D")];

    assert.equal(moveIndex(items, 1, "ArrowDown"), 3);
    assert.equal(moveIndex(items, 3, "ArrowDown"), 5);
    assert.equal(moveIndex(items, 5, "ArrowUp"), 3);
    assert.equal(moveIndex(items, 3, "ArrowUp"), 1);
    assert.equal(moveIndex(items, 3, "Home"), 1);
    assert.equal(moveIndex(items, 3, "End"), 5);
});

test("nothing selectable: the highlight stays where it is", () => {

    const items = [item("x", { disabled: true }), item("Grup", { header: true })];

    assert.equal(moveIndex(items, -1, "ArrowDown"), -1);
    assert.equal(moveIndex(items, -1, "End"), -1);
    assert.equal(moveIndex([], -1, "ArrowDown"), -1);
    assert.equal(moveIndex(null, 2, "ArrowDown"), 2);
});

test("page keys jump several rows and stop at the ends", () => {

    const long = Array.from({ length: 12 }, (_, index) => item(`Öğe ${index}`));

    assert.equal(moveIndex(long, 0, "PageDown", 5), 5);
    assert.equal(moveIndex(long, 9, "PageDown", 5), 11);
    assert.equal(moveIndex(long, 11, "PageDown", 5), 11);
    assert.equal(moveIndex(long, 11, "PageUp", 5), 6);
    assert.equal(moveIndex(long, 3, "PageUp", 5), 0);
    assert.equal(moveIndex(long, 0, "PageUp", 5), 0);
});

test("a key that does not move leaves the highlight alone", () => {

    assert.equal(moveIndex(list, 2, "a"), 2);
});

test("type-ahead finds the first item that starts with the letters", () => {

    assert.equal(typeahead(list, "h", -1), 4);
    assert.equal(typeahead(list, "o", -1), 0);
    assert.equal(typeahead(list, "x", -1), -1);
    assert.equal(typeahead(list, "", -1), -1);
});

test("type-ahead is Turkish-aware (İ/ı, Ü, Ö)", () => {

    const items = [item("Işık"), item("İyi"), item("Üstün"), item("Öncelik")];

    assert.equal(typeahead(items, "ı", -1), 0);
    assert.equal(typeahead(items, "i", -1), 1);
    assert.equal(typeahead(items, "ü", -1), 2);
    assert.equal(typeahead(items, "ö", -1), 3);
});

test("one letter pressed again steps through the matches and wraps", () => {

    // "Daha samimi" (2) and "Daha ciddi" (3) both start with "d"; "Doğal" (1) too.
    assert.equal(typeahead(list, "d", -1), 1);
    assert.equal(typeahead(list, "d", 1), 2);
    assert.equal(typeahead(list, "dd", 1), 2);
    assert.equal(typeahead(list, "ddd", 2), 3);
    assert.equal(typeahead(list, "dddd", 3), 1);
});

test("a growing word stays on the current item while it still matches", () => {

    assert.equal(typeahead(list, "da", 2), 2);
    assert.equal(typeahead(list, "daha c", 2), 3);
    assert.equal(typeahead(list, "daha s", 3), 2);
});

test("type-ahead skips headers and disabled items", () => {

    const items = [item("Dil", { header: true }), item("Dar", { disabled: true }), item("Deniz")];

    assert.equal(typeahead(items, "d", -1), 2);
});

const viewport = { width: 390, height: 800 };

test("the menu opens below the field when it fits", () => {

    const spot = placeMenu({ top: 200, bottom: 246, left: 20, right: 370 }, viewport, 180);

    assert.equal(spot.above, false);
    assert.equal(spot.top, 254);
    assert.equal(spot.left, 20);
    assert.equal(spot.width, 350);
});

test("it flips above when there is more room above than below", () => {

    const spot = placeMenu({ top: 640, bottom: 686, left: 20, right: 370 }, viewport, 300);

    assert.equal(spot.above, true);
    assert.equal(spot.top, 640 - 8 - 300);
});

test("it stays below and scrolls when neither side is big enough", () => {

    const spot = placeMenu({ top: 80, bottom: 126, left: 20, right: 370 }, { width: 390, height: 400 }, 600);

    assert.equal(spot.above, false);
    assert.equal(spot.maxHeight, 400 - 126 - 8 - 10);
});

test("it never leaves the screen sideways", () => {

    const narrow = placeMenu({ top: 100, bottom: 146, left: 300, right: 340 }, viewport, 120);

    assert.ok(narrow.left >= 10);
    assert.ok(narrow.left + narrow.width <= 390 - 10);
    assert.equal(narrow.width, 200);

    const wide = placeMenu({ top: 100, bottom: 146, left: -30, right: 600 }, viewport, 120);

    assert.ok(wide.left >= 10);
    assert.ok(wide.left + wide.width <= 390 - 10);
});

test("a menu with no content height still gets room", () => {

    const spot = placeMenu({ top: 100, bottom: 146, left: 20, right: 370 }, viewport, 0);

    assert.ok(spot.maxHeight >= 140);
});
