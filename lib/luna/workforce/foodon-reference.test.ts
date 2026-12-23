import ExcelJS from "exceljs";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { expect, it } from "vitest";

const directory = "skills/workforce/cafe-operations/";
it("parses pinned FoodOn release references through the installed ExcelJS reader", async () => {
  const relativePath = "references/foodon-v2025-02-01.tsv";
  const manifest = readFileSync(directory + "SKILL.md", "utf8");
  const provenance = readFileSync(directory + "references/foodon-source.md", "utf8");
  expect(manifest).toContain("(" + relativePath + ")");
  expect(provenance).toContain("9e189e6fa6e5d9ba20dde5885f21d356eddb35ea");
  expect(provenance).toContain("CC BY 4.0");
  const file = readFileSync(directory + relativePath, "utf8");
  const sheet = await new ExcelJS.Workbook().csv.read(Readable.from([file]), {
    parserOptions: { delimiter: "\t" },
    map: (value) => value,
  });
  const header = ["concept_id", "label", "parent_labels", "source_template", "parent_ids", "also_called"];
  expect(header.map((_, i) => sheet.getRow(1).getCell(i + 1).value)).toEqual(header);
  const concepts: Array<{ id: string; label: string; parentIds: string[]; source: string }> = [];
  sheet.eachRow((row, index) => {
    if (index === 1) return;
    const [id, label, , source, parents] = header.map((_, i) => String(row.getCell(i + 1).value ?? ""));
    expect(id).toMatch(/^FOODON:\d{8}$/);
    expect(label).not.toBe("");
    expect(["foodon_product_import.ofn", "robot_food_process.ofn", "robot_process.ofn"]).toContain(source);
    const parentIds = parents ? parents.split("|") : [];
    expect(parentIds.every(parent => /^FOODON:\d{8}$/.test(parent))).toBe(true);
    concepts.push({ id, label, parentIds, source });
  });
  expect(concepts).toHaveLength(256);
  expect(new Set(concepts.map(entry => entry.id)).size).toBe(concepts.length);
  const byId = (id: string) => concepts.find(entry => entry.id === id);
  expect(byId("FOODON:00005575")).toMatchObject({ label: "espresso", parentIds: ["FOODON:00001244"] });
  expect(byId("FOODON:00001244")?.label).toBe("coffee beverage");
  expect(byId("FOODON:03303102")).toMatchObject({ label: "espresso coffee bean (roasted, medium ground)", parentIds: ["FOODON:03317450"] });
  expect(byId("FOODON:00004515")).toMatchObject({ label: "oat milk", parentIds: ["FOODON:00001189", "FOODON:00001253"] });
  expect(byId("FOODON:03306581")).toMatchObject({ label: "cow whole milk (pasteurized)", parentIds: ["FOODON:03302116"] });
  expect(byId("FOODON:00004533")).toMatchObject({ label: "food grinding", parentIds: ["FOODON:00002409"] });
  expect(byId("FOODON:00002924")).toMatchObject({ label: "green cardamom pod", parentIds: ["FOODON:00001683"] });
  expect(byId("FOODON:00001085")).toMatchObject({ label: "evaporated milk food product", parentIds: ["FOODON:00001257"] });
  for (const label of ["almond milk", "soybean milk", "tea (steeped)", "syrup", "croissant", "muffin",
    "cinnamon", "ginger food product", "whipped cream", "cane sugar", "honey food product", "cocoa", "vanilla bean food product"]) {
    expect(concepts.some(entry => entry.label === label)).toBe(true);
  }
  expect(concepts.find(entry => entry.label === "fictional cafe seasonal drink")).toBeUndefined();
});

it("ships the source-attributed café activities and methods in the canonical native Skill", () => {
  const manifest = readFileSync(directory + "SKILL.md", "utf8");
  const path = "references/cafe-activities-and-methods.md";
  expect(manifest).toContain("(" + path + ")");
  const reference = readFileSync(directory + path, "utf8");
  for (const code of ["11-9051.00", "11-2021.00", "11-3121.00", "11-3031.00"]) {
    expect(reference).toContain(code);
  }
  expect(reference).toContain("https://www.onetonline.org/help/license");
  expect(reference).toContain("CC BY 4.0");
  expect(reference).toContain("BC Cook Articulation Committee");
  expect(reference).toContain("not the factual recipe");
  expect(reference).toContain("### Business things and relations");
  expect(reference).toContain("*is kept in* a source");
});
