/**
 * Parse natural Portuguese shopping utterances into structured items.
 * Examples:
 *  - "arroz, farinha, feijão, mandioca"
 *  - "2 leites e 3 kg de batata"
 *  - "um pacote de café, meia dúzia de ovos e 500g de queijo"
 */

const WORD_NUMBERS = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  três: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  meio: 0.5,
  meia: 0.5,
};

const UNIT_MAP = {
  kg: "kg",
  quilo: "kg",
  quilos: "kg",
  kilo: "kg",
  kilos: "kg",
  g: "g",
  gr: "g",
  grama: "g",
  gramas: "g",
  l: "L",
  lt: "L",
  litro: "L",
  litros: "L",
  ml: "ml",
  un: "un",
  unidade: "un",
  unidades: "un",
  pct: "pct",
  pacote: "pct",
  pacotes: "pct",
  cx: "cx",
  caixa: "cx",
  caixas: "cx",
  lata: "lata",
  latas: "lata",
  garrafa: "garrafa",
  garrafas: "garrafa",
  duzia: "dz",
  dúzia: "dz",
  duzias: "dz",
  dúzias: "dz",
  bandeja: "bandeja",
  bandejas: "bandeja",
  pote: "pote",
  potes: "pote",
};

const LEADING_FILLERS = [
  /^(?:por favor\s+)?(?:adiciona|adicionar|coloca|colocar|bota|botar|insere|inserir|inclui|incluir|compra|comprar|pega|pegar)\s+/i,
  /^(?:na\s+lista(?:\s+de\s+compras)?\s+)/i,
  /^(?:os?\s+itens?\s+)/i,
];

// Conservative vocabulary for speech without commas. Unknown descriptions stay
// intact rather than guessing that every word is a separate shopping item.
const GROCERY_NAMES = new Set([
  "arroz", "arroz integral", "feijao", "feijao preto", "feijao carioca",
  "cafe", "cafe soluvel", "farinha", "farinha de trigo", "farinha de mandioca",
  "miojo", "macarrao", "macarrao instantaneo", "pera", "peras", "ovo", "ovos",
  "leite", "leites", "leite condensado", "leite em po", "leite de coco",
  "creme de leite", "queijo", "queijo ralado", "queijo minas", "queijo prato",
  "pao", "pao de forma", "pao integral", "pao de queijo", "manteiga", "margarina",
  "requeijao", "iogurte", "presunto", "acucar", "acucar mascavo", "sal",
  "oleo", "oleo de soja", "azeite", "azeite de oliva", "vinagre",
  "banana", "maca", "laranja", "limao", "mamao", "manga", "uva", "abacaxi",
  "melancia", "melao", "morango", "abacate", "tomate", "batata", "batata doce",
  "cebola", "alho", "cenoura", "alface", "couve", "brocolis", "mandioca",
  "pepino", "abobrinha", "abobora", "beterraba", "pimentao", "milho", "ervilha",
  "frango", "carne", "carne moida", "peixe", "sardinha", "atum", "linguica",
  "biscoito", "bolacha", "chocolate", "achocolatado", "aveia", "granola",
  "agua", "agua mineral", "agua de coco", "suco", "refrigerante", "cerveja",
  "molho de tomate", "extrato de tomate", "maionese", "ketchup", "mostarda",
  "detergente", "sabao", "sabao em po", "sabao liquido", "amaciante",
  "agua sanitaria", "desinfetante", "esponja", "papel higienico", "papel toalha",
  "sabonete", "shampoo", "condicionador", "creme dental", "pasta de dente",
]);

function splitRecognizedGroceries(fragment) {
  const words = fragment.trim().split(/\s+/);
  if (words.length < 2 || words.length > 60) return [fragment];
  const memo = new Map();
  function segment(start) {
    if (start === words.length) return [];
    if (memo.has(start)) return memo.get(start);
    // Prefer a complete compound name over its individual words.
    for (let end = Math.min(words.length, start + 8); end > start; end--) {
      const candidate = words.slice(start, end).join(" ");
      const item = parseSingleFragment(candidate);
      if (!item || !GROCERY_NAMES.has(normalizeName(item.name))) continue;
      const rest = segment(end);
      if (rest !== null) {
        const result = [candidate, ...rest];
        memo.set(start, result);
        return result;
      }
    }
    memo.set(start, null);
    return null;
  }
  return segment(0) || [fragment];
}

function capitalize(str) {
  if (!str) return "";
  return str.charAt(0).toUpperCase() + str.slice(1);
}

export function normalizeName(name) {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function parseSingleFragment(raw) {
  let text = raw.trim().replace(/^[•\-–—]+/, "").replace(/[.!?]+$/, "").trim();
  if (!text) return null;

  let quantity = 1;
  let unit = "un";

  // Match leading numeric or word quantity, optionally followed by unit and "de"
  const qtyMatch = text.match(
    /^(\d+(?:[.,]\d+)?|um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|meio|meia)\s*(?:([a-zA-ZÀ-ÿ]+)\s+)?(?:de\s+)?(.+)$/i
  );

  if (qtyMatch) {
    const rawQty = qtyMatch[1].toLowerCase();
    const maybeUnit = qtyMatch[2] ? qtyMatch[2].toLowerCase() : null;
    const rest = qtyMatch[3].trim();

    const parsedQty =
      rawQty in WORD_NUMBERS
        ? WORD_NUMBERS[rawQty]
        : Number(rawQty.replace(",", "."));

    if (!Number.isNaN(parsedQty) && parsedQty > 0) {
      if (maybeUnit && maybeUnit in UNIT_MAP) {
        quantity = parsedQty;
        unit = UNIT_MAP[maybeUnit];
        text = rest;
      } else if (maybeUnit && !rest) {
        quantity = parsedQty;
        text = maybeUnit;
      } else {
        // e.g. "2 leites" -> maybeUnit is "leites" or part of name
        quantity = parsedQty;
        text = maybeUnit ? `${maybeUnit} ${rest}`.trim() : rest;
      }
    }
  } else {
    // Handle compact forms like "500g de queijo" or "2kg batata"
    const compactMatch = text.match(/^(\d+(?:[.,]\d+)?)(kg|g|gr|l|lt|ml)\s+(?:de\s+)?(.+)$/i);
    if (compactMatch) {
      const parsedQty = Number(compactMatch[1].replace(",", "."));
      const u = compactMatch[2].toLowerCase();
      if (!Number.isNaN(parsedQty) && parsedQty > 0 && u in UNIT_MAP) {
        quantity = parsedQty;
        unit = UNIT_MAP[u];
        text = compactMatch[3].trim();
      }
    }
  }

  text = text.replace(/^(?:de|do|da|dos|das)\s+/i, "").trim();
  if (!text || text.length < 2) return null;

  return {
    name: capitalize(text),
    quantity,
    unit,
  };
}

export function parseShoppingItems(utterance) {
  if (!utterance || typeof utterance !== "string") return [];

  let cleaned = utterance.trim();
  for (const rx of LEADING_FILLERS) {
    cleaned = cleaned.replace(rx, "");
  }
  cleaned = cleaned.replace(/\s+(?:na\s+lista(?:\s+de\s+compras)?|por\s+favor)$/i, "").trim();

  // Split by comma, semicolon, newline, " e ", " mais ", " também "
  const parts = cleaned
    .split(/(?:\s*[,;\n]\s*|\s+\be\b\s+|\s+\bmais\b\s+|\s+\btamb[eé]m\b\s+)/i)
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap(splitRecognizedGroceries);

  const items = [];
  const seen = new Set();

  for (const part of parts) {
    const parsed = parseSingleFragment(part);
    if (!parsed) continue;
    const key = normalizeName(parsed.name);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(parsed);
  }

  return items;
}
