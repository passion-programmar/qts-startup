import assert from "node:assert/strict";
import test from "node:test";
import places from "@/app/users/address-places.json";
import { ADDRESS_COUNTRIES, NATIONALITY_BY_COUNTRY, normalizeAddress } from "@/app/users/address-fields";

test("each of the five countries gives a nationality", () => {
  assert.deepEqual(Object.keys(NATIONALITY_BY_COUNTRY).sort(), [...ADDRESS_COUNTRIES].sort());
  assert.equal(NATIONALITY_BY_COUNTRY.Romania, "Romanian");
  assert.equal(NATIONALITY_BY_COUNTRY["United States"], "American");
});

const PLACES = places as Record<string, Record<string, string[]>>;

test("the address list has only the five countries, each with provinces and cities", () => {
  assert.deepEqual(ADDRESS_COUNTRIES, ["Estonia", "Latvia", "Poland", "Romania", "United States"]);
  assert.equal(Object.keys(PLACES.Romania).length, 42);
  assert.equal(Object.keys(PLACES.Poland).length, 16);
  assert.equal(Object.keys(PLACES.Estonia).length, 15);
  assert.equal(Object.keys(PLACES.Latvia).length, 43);
  assert.equal(Object.keys(PLACES["United States"]).length, 51);
  for (const provinces of Object.values(PLACES)) {
    for (const [province, cities] of Object.entries(provinces)) assert.ok(cities.length > 0, province);
  }
  // The main city is first, so picking a province fills it.
  assert.equal(PLACES.Romania.Cluj[0], "Cluj-Napoca");
  assert.equal(PLACES.Poland.Masovian[0], "Warsaw");
  assert.equal(PLACES.Estonia.Harju[0], "Tallinn");
  assert.equal(PLACES.Latvia.Riga[0], "Riga");
  // City districts are not cities.
  assert.equal(PLACES.Poland.Masovian.includes("Mokotów"), false);
});

test("saved addresses get the list's spelling and a missing province is filled from the city", () => {
  assert.deepEqual(normalizeAddress({ country: "Romania", city: "BraŞov", province: "Brasov" }),
    { country: "Romania", city: "Brașov", province: "Brașov" });
  assert.deepEqual(normalizeAddress({ country: "Romania", city: "Iasi", province: "Iasi" }),
    { country: "Romania", city: "Iași", province: "Iași" });
  assert.deepEqual(normalizeAddress({ country: "Romania", city: "Cluj-Napoca", province: "" }),
    { country: "Romania", city: "Cluj-Napoca", province: "Cluj" });
  assert.deepEqual(normalizeAddress({ country: "Poland", city: "Krakow", province: "Lesser Poland" }),
    { country: "Poland", city: "Kraków", province: "Lesser Poland" });
  assert.deepEqual(normalizeAddress({ country: "USA", city: "", province: "" }),
    { country: "United States", city: "", province: "" });
  // A city not in the list is kept as typed.
  assert.deepEqual(normalizeAddress({ country: "Estonia", city: "Kose", province: "Harju" }),
    { country: "Estonia", city: "Kose", province: "Harju" });
});
