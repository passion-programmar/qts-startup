"use client";

// The profile's Country, City and Province (2026-12-23, the Manager): only Romania, Poland, Estonia,
// Latvia and the United States, each with its provinces and cities. Picking a city fills its
// province; picking a province fills its main city (unless the city is already in it). A city not
// in the list can still be typed. Saved values stay plain text, as before.
//
// The list (address-places.json) is country → province → cities, biggest city first. It was built
// from GeoNames (towns over 7,000 people in Romania, 10,000 in Poland, 2,000 in Estonia, 50,000 in
// the United States, plus every county seat); Latvia's 2021 regions and towns are by hand.
import { useState } from "react";
import places from "@/app/users/address-places.json";
import { CountryFlag } from "@/app/users/country-flag";
import { foldText, SearchPicker, type PickerOption } from "@/app/users/search-picker";
import { countryCodeOf } from "@/server/users/country-code";

type Places = Record<string, Record<string, string[]>>;
const PLACES = places as Places;
export const ADDRESS_COUNTRIES = Object.keys(PLACES);

/** (2026-12-23, the Manager) Picking a country writes its nationality into Application facts. */
export const NATIONALITY_BY_COUNTRY: Record<string, string> = {
  Estonia: "Estonian",
  Latvia: "Latvian",
  Poland: "Polish",
  Romania: "Romanian",
  "United States": "American",
};

function findIn(list: string[], text: string): string | null {
  const needle = foldText(text);
  return needle ? list.find((item) => foldText(item) === needle) ?? null : null;
}

/** A saved country as one of the five ("USA", "romania" → the list's name), or the text as it was. */
function canonicalCountry(text: string): string {
  const trimmed = text.trim();
  const byName = findIn(ADDRESS_COUNTRIES, trimmed);
  if (byName) return byName;
  const code = countryCodeOf(trimmed);
  return ADDRESS_COUNTRIES.find((name) => countryCodeOf(name) === code) ?? trimmed;
}

/** The province a city is in, when the city is in only one of the country's provinces. */
function provinceOfCity(provinces: Record<string, string[]>, city: string): string | null {
  const matches = Object.keys(provinces).filter((province) => findIn(provinces[province], city));
  return matches.length === 1 ? matches[0] : null;
}

/** The saved address with clean spellings ("BraŞov" → "Brașov") and a missing province filled in. */
export function normalizeAddress(input: { country: string; city: string; province: string }) {
  const country = canonicalCountry(input.country);
  const provinces = PLACES[country];
  if (!provinces) return { country, city: input.city.trim(), province: input.province.trim() };
  const province = findIn(Object.keys(provinces), input.province) ?? input.province.trim();
  const city = (provinces[province] && findIn(provinces[province], input.city))
    ?? findIn(Object.values(provinces).flat(), input.city)
    ?? input.city.trim();
  return { country, city, province: province || provinceOfCity(provinces, city) || "" };
}

export function AddressFields({
  fieldId,
  defaultCountry,
  defaultCity,
  defaultProvince,
}: {
  fieldId: (name: string) => string;
  defaultCountry: string;
  defaultCity: string;
  defaultProvince: string;
}) {
  // Nationality is a plain text box further down the form (Application facts): a new country
  // overwrites it; it can still be edited by hand afterwards.
  function fillNationality(picked: string) {
    const input = document.getElementById(fieldId("nationality"));
    const nationality = NATIONALITY_BY_COUNTRY[picked];
    if (input instanceof HTMLInputElement && nationality) input.value = nationality;
  }

  const [address, setAddress] = useState(() =>
    normalizeAddress({ country: defaultCountry, city: defaultCity, province: defaultProvince }));
  const { country, city, province } = address;
  const provinces = PLACES[country];
  const countryCode = countryCodeOf(country);

  const countryOptions = (): PickerOption[] =>
    ADDRESS_COUNTRIES.map((name) => ({ key: name, label: name, icon: <CountryFlag code={countryCodeOf(name)} name={name} /> }));

  const provinceOptions = (): PickerOption[] =>
    Object.keys(provinces ?? {}).map((name) => ({ key: name, label: name }));

  // The chosen province's cities first, biggest first; then every other city of the country, A–Z,
  // with its province beside it (so the search still finds a city in another province).
  const cityOptions = (): PickerOption[] => {
    if (!provinces) return [];
    const own = (provinces[province] ?? []).map((name) => ({ key: `${province}\n${name}`, label: name }));
    const rest = Object.entries(provinces)
      .filter(([inProvince]) => inProvince !== province)
      .flatMap(([inProvince, cities]) => cities.map((name) => ({ key: `${inProvince}\n${name}`, label: name, hint: inProvince })))
      .sort((a, b) => a.label.localeCompare(b.label) || a.hint.localeCompare(b.hint));
    return [...own, ...rest];
  };

  return (
    <>
      <SearchPicker
        id={fieldId("country")}
        label="Country"
        name="country"
        onClear={() => setAddress({ country: "", city: "", province: "" })}
        onPick={(picked) => {
          if (picked === country) return;
          setAddress({ country: picked, city: "", province: "" });
          fillNationality(picked);
        }}
        options={countryOptions}
        placeholder="Choose a country"
        searchLabel="Search country"
        selectedKey={provinces ? country : null}
        value={country}
        valueIcon={<CountryFlag code={countryCode} name={country} />}
      />
      <SearchPicker
        disabled={!provinces}
        disabledText={country ? city || "Choose one of the five countries" : "Choose a country first"}
        id={fieldId("city")}
        label="City"
        name="city"
        onClear={() => setAddress((current) => ({ ...current, city: "" }))}
        onCustom={(text) => setAddress((current) => ({ ...current, city: text }))}
        onPick={(key) => {
          const [inProvince, name] = key.split("\n");
          setAddress((current) => ({ ...current, city: name, province: inProvince }));
        }}
        options={cityOptions}
        placeholder="Choose a city"
        searchLabel="Search or type a city"
        selectedKey={provinces?.[province] && findIn(provinces[province], city) ? `${province}\n${findIn(provinces[province], city)}` : null}
        value={city}
      />
      <SearchPicker
        disabled={!provinces}
        disabledText={country ? province || "Choose one of the five countries" : "Choose a country first"}
        id={fieldId("province")}
        label="Province / state"
        name="province"
        onClear={() => setAddress((current) => ({ ...current, province: "" }))}
        onPick={(picked) => setAddress((current) => {
          const cities = provinces?.[picked] ?? [];
          const keepCity = findIn(cities, current.city);
          return { ...current, province: picked, city: keepCity ?? cities[0] ?? "" };
        })}
        options={provinceOptions}
        placeholder="Choose a province or state"
        searchLabel="Search province or state"
        selectedKey={provinces?.[province] ? province : null}
        value={province}
      />
    </>
  );
}
