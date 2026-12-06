
import { useEffect, useMemo, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { createWorker } from "tesseract.js";
import {
  Shield, Users, Camera, Trophy, CalendarDays,
  LogIn, LogOut, RefreshCw, Plus, Save,
  ImagePlus
} from "lucide-react";

const supabase =
  import.meta.env.VITE_SUPABASE_URL &&
  import.meta.env.VITE_SUPABASE_ANON_KEY
    ? createClient(
        import.meta.env.VITE_SUPABASE_URL,
        import.meta.env.VITE_SUPABASE_ANON_KEY
      )
    : null;

const statusLabels = {
  played: "Gespielt",
  subbed_in: "Eingewechselt",
  bench: "Ersatzbank",
  absent: "Nicht teilgenommen"
};


function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/ø/g, "o")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}


function cleanCandidateName(value) {
  const name = String(value || "")
    .replace(/[|•·]/g, " ")
    .replace(/^\s*(?:R\d+\s*)+/i, "") // game rank badges (R3/R4/R5)
    .replace(/^\s*[\d.,:#-]+\s*/, "")
    .replace(/^([A-Za-z]{1,3})\s+(\d{4,})$/, "$1$2") // OCR may split an alphanumeric player ID such as "JC 28102"
    .replace(/\s+/g, " ")
    .replace(/^[^A-Za-zÄÖÜäöüß0-9]+|[^A-Za-zÄÖÜäöüß0-9.'’ -]+$/g, "")
    .trim();

  const ignored = [
    "gesamte kampfkraft", "weltuntergangszeit", "rang",
    "kommandant", "punkte", "eigene persönliche punkte",
    "feindliche persönliche punkte", "teilnehmer des kampfes",
    "team 1", "team 2", "schlachtfeld details", "kampfzeit",
    "antrag zum kampf", "regeln", "myh", "vs", "tycoon"
  ];
  const normalized = normalize(name);
  if (!name || ignored.some(word => normalized.includes(normalize(word)))) return "";
  if (name.length < 2 || name.length > 32 || !/[A-Za-zÄÖÜäöüß]/.test(name)) return "";
  if (/^\d+$/.test(name) || /^(r\d+|vs)$/i.test(name)) return "";
  // Reject common OCR fragments that are clearly UI counters/timestamps.
  if (/^\d/.test(name) || /\b(?:19|20)\d{2}\b/.test(name)) return "";
  return name;
}

function extractCandidates(lines, imageWidth, imageHeight) {
  const candidates = [];
  const seen = new Set();

  for (const line of lines || []) {
    const raw = String(line?.text || "").trim();
    if (!raw) continue;

    const withoutOverlays = raw
      .replace(/Antrag\s*zum\s*Kampf/gi, " ")
      .replace(/Nicht\s*teilnehmen/gi, " ")
      .replace(/AntragzumKampf/gi, " ")
      .replace(/Nichtteilnehmen/gi, " ");

    // OCR may add short junk tokens around a real name. Test short word
    // groups independently so "RE Harry Hir A" can yield "Harry Hir".
    const tokens = withoutOverlays.match(/[A-Za-zÄÖÜäöüßØø0-9=.'’-]+/g) || [];
    const phrases = [];
    for (let size = 1; size <= Math.min(6, tokens.length); size++) {
      for (let index = 0; index + size <= tokens.length; index++) {
        const phrase = tokens.slice(index, index + size).join(" ");
        if (size === 1 && normalize(phrase).length < 2) continue;
        phrases.push(phrase);
      }
    }
    phrases.push(withoutOverlays);

    const box = line.bbox || {};
    const x = Number(box.x0 || 0);
    const y = Number(box.y0 || 0);
    if (imageWidth && imageHeight && (x < 0 || y < 0)) continue;

    for (const phrase of phrases) {
      const text = cleanCandidateName(phrase);
      const key = normalize(text);
      if (!text || !key || seen.has(key)) continue;
      seen.add(key);
      candidates.push({ name: text, bbox: box });
    }
  }

  return candidates;
}
async function detectRosterStatuses(file) {
  // The registration screenshots may not contain OCR bounding boxes. Detect
  // the green check marks directly in the two fixed checkbox columns instead.
  // Both columns use a green check mark; the column identifies the status.
  try {
    const image = new Image();
    const url = URL.createObjectURL(file);
    image.src = url;
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
    });

    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);

    const width = canvas.width;
    const height = canvas.height;
    // Checkbox columns measured from the supplied 831px-wide roster image:
    // green-player checkbox around 60-67%, blue-reserve checkbox around 84-91%.
    // Keep the columns separate so a blue reserve check is not read as green.
    const greenLeft = Math.floor(0.53 * width);
    const greenRight = Math.ceil(0.62 * width);
    const blueLeft = Math.floor(0.75 * width);
    const blueRight = Math.ceil(0.85 * width);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const greenCounts = new Uint16Array(height);
    const blueCounts = new Uint16Array(height);

    for (let y = Math.floor(height * 0.30); y < Math.floor(height * 0.80); y++) {
      for (let x = greenLeft; x < greenRight; x++) {
        const offset = (y * width + x) * 4;
        const red = pixels[offset], green = pixels[offset + 1], blue = pixels[offset + 2];
        if (green > 100 && green > red * 1.25 && green > blue * 1.10) greenCounts[y]++;
      }
      for (let x = blueLeft; x < blueRight; x++) {
        const offset = (y * width + x) * 4;
        const red = pixels[offset], green = pixels[offset + 1], blue = pixels[offset + 2];
        if (green > 100 && green > red * 1.25 && green > blue * 1.10) blueCounts[y]++;
      }
    }

    const detected = [];
    let clusterStart = -1;
    for (let y = Math.floor(height * 0.30); y <= Math.floor(height * 0.80); y++) {
      const active = y < height * 0.80 && greenCounts[y] + blueCounts[y] >= 5;
      if (active && clusterStart < 0) clusterStart = y;
      if (!active && clusterStart >= 0) {
        const clusterEnd = y - 1;
        if (clusterEnd - clusterStart >= 7) {
          let greenTotal = 0, blueTotal = 0;
          for (let row = clusterStart; row <= clusterEnd; row++) {
            greenTotal += greenCounts[row];
            blueTotal += blueCounts[row];
          }
          const centerY = (clusterStart + clusterEnd) / 2;
          if (greenTotal > 18 && greenTotal > blueTotal * 1.25) {
            detected.push({ y: centerY, status: "played" });
          } else if (blueTotal > 18 && blueTotal > greenTotal * 1.25) {
            detected.push({ y: centerY, status: "bench" });
          }
        }
        clusterStart = -1;
      }
    }

    URL.revokeObjectURL(url);
    return detected;
  } catch {
    return [];
  }
}

function similarity(a, b) {
  const x = normalize(a), y = normalize(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const prev = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= y.length; j++) {
      const old = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + (x[i - 1] === y[j - 1] ? 0 : 1));
      diagonal = old;
    }
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}

function normalizeUnicodeName(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    // Normalize common look-alike characters shared by Latin and Cyrillic.
    // This lets mixed-script roster entries compare consistently.
    .replace(/[а-яё]/g, char => ({
      "а": "a", "е": "e", "о": "o", "р": "p",
      "с": "c", "х": "x", "у": "y", "к": "k",
      "м": "m", "т": "t", "в": "b", "н": "h",
      "і": "i"
    }[char] || char))
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function matchKnownPlayer(name, list, allowFuzzy = true) {
  const needle = normalize(name);
  if (!needle || needle.length < 2) return null;

  // This Cyrillic roster name is visually read by Tesseract as Latin glyphs.
  // Treat that OCR spelling as a dedicated alias and never let it fall
  // through to general fuzzy matching (which could select an unrelated player).
  if (needle === "nobpbiu") {
    const targetName = normalizeUnicodeName("ДОБРЫЙ DS");
    const target = list.find(player =>
      normalizeUnicodeName(player.name) === targetName
    );
    // Never let this known Cyrillic OCR fragment fall through to fuzzy
    // matching and accidentally select a different Latin-script player.
    return target || null;
  }

  const exact = list.find(player => normalize(player.name) === needle);
  if (exact) return exact;

  // A clearly read, longer beginning of a saved player name may be enough
  // even when its OCR box falls outside the strict fuzzy-match geometry.
  // Only accept it when at least six characters match and exactly one
  // roster entry has that prefix (e.g. "Thorben" -> "Thorben24110").
  const uniqueLongPrefixMatches = needle.length >= 6
    ? list.filter(player => normalize(player.name).startsWith(needle))
    : [];
  if (uniqueLongPrefixMatches.length === 1) return uniqueLongPrefixMatches[0];

  if (!allowFuzzy) return null;

  // Tesseract commonly confuses lowercase l with capital I in short
  // alphanumeric player names (for example "Glo67" for "GIO 67").
  // Accept only a unique match after this narrowly scoped OCR normalization.
  const ocrLetterMatches = list.filter(player => {
    const saved = normalize(player.name);
    if (saved.length !== needle.length) return false;
    const corrected = needle.replace(/l/g, "i").replace(/0/g, "o");
    return saved === corrected;
  });
  if (ocrLetterMatches.length === 1) return ocrLetterMatches[0];

  // Recover a single missing or misread first character, but only when the
  // remaining suffix matches one saved player exactly. This covers OCR
  // reading "Iarak" as "larak" and dropping the initial G in "GIO 67".
  const leadingCharacterMatches = list.filter(player => {
    const saved = normalize(player.name);
    const missingFirstCharacter = saved.length >= 4 && saved.slice(1) === needle;
    const confusedCapitalI = saved.length >= 4 &&
      saved.length === needle.length &&
      saved[0] === "i" && needle[0] === "l" &&
      saved.slice(1) === needle.slice(1);
    return missingFirstCharacter || confusedCapitalI;
  });
  if (leadingCharacterMatches.length === 1) return leadingCharacterMatches[0];
  // Two-letter OCR fragments are accepted only as a unique prefix of one
  // saved roster name. This handles names partly hidden by in-game overlays
  // (for example "JC" for the saved player "JC28102") without fuzzy guessing.
  if (/^[a-z]{2}$/.test(needle)) {
    const prefixMatches = list.filter(player => normalize(player.name).startsWith(needle));
    return prefixMatches.length === 1 ? prefixMatches[0] : null;
  }
  // A three-character OCR fragment may contain one OCR substitution,
  // but only against a complete four-character roster name. Never compare
  // it with arbitrary substrings of long names (which creates false players).
  if (needle.length === 3) {
    const shortMatches = list
      .map(player => ({ player, score: similarity(normalize(player.name), needle) }))
      .filter(match => normalize(match.player.name).length === 4)
      .sort((a, b) => b.score - a.score);
    const best = shortMatches[0];
    const second = shortMatches[1];
    return best && best.score >= 0.75 &&
      (!second || best.score - second.score >= 0.25)
      ? best.player
      : null;
  }

  // OCR sometimes appends junk to the end of a visible name
  // (e.g. "Neganase" for "Negan") or confuses letters near the end
  // (e.g. "AliceZonee" for "AliceZombieland"). Compare the shared prefix,
  // but require at least six matching leading characters for non-prefix cases
  // and a clearly unique best roster entry.
  if (needle.length >= 5) {
    const prefixMatches = list.map(player => {
      const saved = normalize(player.name);
      let common = 0;
      while (common < Math.min(saved.length, needle.length) &&
             saved[common] === needle[common]) common++;
      const isContainedPrefix = saved.startsWith(needle) || needle.startsWith(saved);
      const score = isContainedPrefix && Math.min(saved.length, needle.length) >= 5
        ? 1
        : common >= 6 && common / needle.length >= 0.68 && common / saved.length >= 0.45
          ? common / needle.length
          : 0;
      return { player, score };
    }).filter(match => match.score > 0).sort((a, b) => b.score - a.score);
    const bestPrefix = prefixMatches[0];
    const secondPrefix = prefixMatches[1];
    if (bestPrefix && (!secondPrefix || bestPrefix.score - secondPrefix.score >= 0.20)) {
      return bestPrefix.player;
    }
  }

  // OCR often misreads one or two letters inside a visible name fragment.
  // Compare the OCR text against every same-sized window of each saved name,
  // rather than requiring an exact contiguous substring.
  const fragmentScore = (candidate, fragment) => {
    if (candidate.includes(fragment)) return 1;
    let bestScore = 0;
    const minLength = Math.max(1, fragment.length - 2);
    const maxLength = Math.min(candidate.length, fragment.length + 2);
    for (let size = minLength; size <= maxLength; size++) {
      for (let start = 0; start + size <= candidate.length; start++) {
        bestScore = Math.max(bestScore, similarity(candidate.slice(start, start + size), fragment));
      }
    }
    return bestScore;
  };

  const ranked = list.map(player => {
    const candidate = normalize(player.name);
    const score = needle.length >= 4 ? fragmentScore(candidate, needle) : similarity(candidate, needle);
    return { player, score };
  }).sort((a, b) => b.score - a.score);

  const best = ranked[0];
  const second = ranked[1];
  if (!best) return null;

  // Short fragments are inherently ambiguous; require a stronger score.
  const minScore = needle.length >= 8 ? 0.72 : needle.length >= 6 ? 0.84 : 0.94;
  const clearWinner = !second || best.score - second.score >= 0.16;
  return best.score >= minScore && clearWinner ? best.player : null;
}

export default function App() {
  const [session, setSession] = useState(null);
  const [players, setPlayers] = useState([]);
  const [events, setEvents] = useState([]);
  const [eventRows, setEventRows] = useState([]);
  const [page, setPage] = useState("dashboard");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  const [title, setTitle] = useState("Dünenkampf");
  
  const [team, setTeam] = useState("Team 1");

  const [registrationProgress, setRegistrationProgress] = useState("");
  const [resultProgress, setResultProgress] = useState("");

  const [eventDate, setEventDate] = useState(
    new Date().toISOString().slice(0, 10)
  );
  const [registrationText, setRegistrationText] = useState("");
  const [resultText, setResultText] = useState("");
  const [registrationDetections, setRegistrationDetections] = useState([]);
  const [resultDetections, setResultDetections] = useState([]);
  const [newPlayer, setNewPlayer] = useState("");
  const [playerListText, setPlayerListText] = useState("");

  const isAdmin = useMemo(() => {
    const allowed = ["sonnendrache@hotmail.com"];
    return !!session &&
      allowed.includes(session.user.email?.toLowerCase());
  }, [session]);

  useEffect(() => {
    if (!supabase) {
      setMessage("Bitte zuerst die Supabase-Zugangsdaten eintragen.");
      return;
    }

    supabase.auth.getSession().then(({ data }) =>
      setSession(data.session)
    );

    const { data: listener } = supabase.auth.onAuthStateChange(
      (_event, currentSession) => setSession(currentSession)
    );

    return () => listener.subscription.unsubscribe();
  }, []);

  async function loadData() {
    if (!supabase) return;
    setLoading(true);

    const [p, e, r] = await Promise.all([
      supabase.from("players").select("*").order("name"),
      supabase.from("events").select("*")
        .order("event_date", { ascending: false }),
      supabase.from("event_players").select(
        "*, players(name), events(event_date)"
      )
    ]);

    if (p.error || e.error || r.error) {
      setMessage(
        p.error?.message || e.error?.message || r.error?.message
      );
    } else {
      setPlayers(p.data || []);
      setEvents(e.data || []);
      setEventRows(r.data || []);
    }
    setLoading(false);
  }

  useEffect(() => {
    loadData();
  }, [session]);

  
const [password, setPassword] = useState("");

async function login() {
  if (!supabase || !email.trim() || !password) {
    setMessage("Bitte E-Mail und Passwort eingeben.");
    return;
  }

  setLoading(true);

  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password
  });

  if (error) {
    setMessage("Anmeldung fehlgeschlagen: " + error.message);
  } else {
    setSession(data.session);
    setPassword("");
    setMessage("Erfolgreich angemeldet.");
    setPage("dashboard");
  }

  setLoading(false);
}


  async function logout() {
    await supabase?.auth.signOut();
    setSession(null);
    setPage("dashboard");
  }


async function scanImages(files, type) {
  const selectedFiles = Array.from(files || []);
  if (!selectedFiles.length) return;

  setLoading(true);
  const setProgress = type === "registration" ? setRegistrationProgress : setResultProgress;
  const setText = type === "registration" ? setRegistrationText : setResultText;
  const setDetections = type === "registration" ? setRegistrationDetections : setResultDetections;

  setText("");
  setDetections([]);
  setProgress("Vorbereitung ...");

  let worker;
  let combinedText = "";
  const combinedDetections = [];

  try {
    worker = await createWorker("deu+eng");

    for (let i = 0; i < selectedFiles.length; i++) {
      const file = selectedFiles[i];
      setProgress(`Bild ${i + 1} von ${selectedFiles.length}: ${file.name}`);

      const result = await worker.recognize(file, {}, { text: true, blocks: true });
      combinedText += `\n\n--- BILD ${i + 1}: ${file.name} ---\n${result.data.text || ""}`;

      const imageWidth = result.data.imageSize?.width || 831;
      const imageHeight = result.data.imageSize?.height || 1920;
      // Request Tesseract block output so each recognized name keeps its
      // vertical position. Status marks are then matched to the same player row,
      // never paired by list order.
      const blockLines = (result.data.blocks || []).flatMap(block =>
        (block.paragraphs || []).flatMap(paragraph =>
          (paragraph.lines || []).map(line => ({
            text: line.text || "",
            bbox: line.bbox || null
          }))
        )
      );
      const ocrLines = blockLines.length
        ? blockLines
        : (Array.isArray(result.data.lines) && result.data.lines.length
            ? result.data.lines
            : String(result.data.text || "")
                .split(/\r?\n/)
                .map(text => ({ text, bbox: null })));
      const candidates = extractCandidates(ocrLines, imageWidth, imageHeight);

      // Run a second OCR pass on the left-hand name strip. In some roster
      // screenshots, buttons cover the right side of the name row and the
      // full-image OCR misses short names such as "mrki". The crop excludes
      // most of the overlay and its coordinates are translated back so the
      // normal row-based checkbox matching still works.
      if (type === "registration") {
        let cropUrl;
        try {
          const sourceImage = new Image();
          cropUrl = URL.createObjectURL(file);
          sourceImage.src = cropUrl;
          await new Promise((resolve, reject) => {
            sourceImage.onload = resolve;
            sourceImage.onerror = reject;
          });
          const cropX = Math.floor(imageWidth * 0.23);
          const cropWidth = Math.floor(imageWidth * 0.43);
          const cropY = Math.floor(imageHeight * 0.20);
          const cropHeight = Math.floor(imageHeight * 0.70);
          // Enlarge the player-name strip before OCR. Names such as "GIO 67"
          // can be visually clear in the source screenshot but missed when
          // the full roster image is processed at its original resolution.
          const cropScale = 2;
          const nameCanvas = document.createElement("canvas");
          nameCanvas.width = cropWidth * cropScale;
          nameCanvas.height = cropHeight * cropScale;
          const nameContext = nameCanvas.getContext("2d", { willReadFrequently: true });
          nameContext.imageSmoothingEnabled = true;
          nameContext.imageSmoothingQuality = "high";
          nameContext.drawImage(
            sourceImage,
            cropX, cropY, cropWidth, cropHeight,
            0, 0, nameCanvas.width, nameCanvas.height
          );
          const cropResult = await worker.recognize(nameCanvas, {}, { text: true, blocks: true });
          // Include the dedicated name-crop OCR in the editable diagnostic text.
          // The primary OCR log alone cannot show whether the second pass saw a name.
          combinedText += `\\n\\n--- NAME-AUSSCHNITT OCR: ${file.name} ---\\n${cropResult.data.text || "(kein Text erkannt)"}`;
          const cropLines = (cropResult.data.blocks || []).flatMap(block =>
            (block.paragraphs || []).flatMap(paragraph =>
              (paragraph.lines || []).map(line => ({
                text: line.text || "",
                bbox: line.bbox ? {
                  x0: Number(line.bbox.x0) / cropScale + cropX,
                  x1: Number(line.bbox.x1) / cropScale + cropX,
                  y0: Number(line.bbox.y0) / cropScale + cropY,
                  y1: Number(line.bbox.y1) / cropScale + cropY
                } : null
              }))
            )
          );
          const fallbackCropLines = cropLines.length
            ? cropLines
            : String(cropResult.data.text || "").split(/\r?\n/).map(text => ({ text, bbox: null }));
          candidates.push(...extractCandidates(fallbackCropLines, imageWidth, imageHeight)
            .map(candidate => ({ ...candidate, fromNameCrop: true })));
        } catch {
          // The primary OCR result remains usable if the optional crop pass fails.
        } finally {
          if (cropUrl) URL.revokeObjectURL(cropUrl);
        }
      }

      // OCR creates many possible word groups. Only keep candidates that
      // confidently match a player from the shared roster.
      const matchedPlayers = new Map();
      const matchDiagnostics = [];
      for (const candidate of candidates) {
        const box = candidate?.bbox || {};
        const candidateX = Number(box.x0);
        const candidateY = Number(box.y0);
        const hasNameGeometry = Number.isFinite(candidateX) &&
          Number.isFinite(candidateY) &&
          candidateX >= imageWidth * 0.22 &&
          candidateX <= imageWidth * 0.66 &&
          candidateY >= imageHeight * 0.30 &&
          candidateY <= imageHeight * 0.80;
        // Exact full-name OCR remains usable anywhere. Approximate fragments
        // are trusted only when their OCR box lies inside the actual player-name
        // rows. The enlarged crop can still contain overlay text; treating every
        // crop line as trusted lets unrelated fragments falsely match long names.
        const player = matchKnownPlayer(candidate.name, players, hasNameGeometry);
        if (candidate?.fromNameCrop || player?.name === "Thorben" || player?.name === "AliceZombieland" ||
            /thorb|alice/i.test(candidate.name)) {
          matchDiagnostics.push(
            `${candidate.fromNameCrop ? "Ausschnitt" : "Haupt-OCR"}: "${candidate.name}" @ x=${Math.round(candidateX || 0)}, y=${Math.round(candidateY || 0)}; fuzzy=${hasNameGeometry}; Treffer=${player?.name || "keiner"}`
          );
        }
        if (!player) continue;
        const previous = matchedPlayers.get(player.id);
        if (!previous || normalize(candidate.name).length > normalize(previous.candidate.name).length) {
          matchedPlayers.set(player.id, { player, candidate });
        }
      }

      if (matchDiagnostics.length) {
        combinedText += `\\n\\n--- SPIELER-ABGLEICH DIAGNOSE ---\\n${matchDiagnostics.slice(0, 100).join("\\n")}`;
      }
      const orderedMatches = [...matchedPlayers.values()];
      // Match each checked box to the OCR name in the same visual row.
      // In this game layout the checkbox sits below the name by roughly 6%
      // of image height. If OCR geometry is missing or no nearby check exists,
      // leave the status unknown rather than shifting another player's status.
      const rowStatuses = type === "registration"
        ? await detectRosterStatuses(file)
        : [];

      orderedMatches.forEach(({ player, candidate }) => {
        let status = type === "registration" ? "unknown" : "result";
        const box = candidate?.bbox;
        if (type === "registration" && box &&
            Number.isFinite(Number(box.y0)) && Number.isFinite(Number(box.y1)) &&
            rowStatuses.length) {
          const nameCenterY = (Number(box.y0) + Number(box.y1)) / 2;
          const expectedCheckY = nameCenterY + imageHeight * 0.06;
          const nearest = rowStatuses
            .map(mark => ({ ...mark, distance: Math.abs(mark.y - expectedCheckY) }))
            .sort((a, b) => a.distance - b.distance)[0];
          if (nearest && nearest.distance <= imageHeight * 0.035) {
            status = nearest.status;
          }
        }
        combinedDetections.push({
          name: player.name,
          status,
          source: file.name
        });
      });

      setText(combinedText);
      setDetections([...combinedDetections]);
    }

    // Merge repeated names from multiple screenshots without losing a confirmed status.
    const merged = new Map();
    for (const item of combinedDetections) {
      const key = normalize(item.name);
      const old = merged.get(key);
      if (!old) {
        merged.set(key, item);
      } else if (old.status === "unknown" && item.status !== "unknown") {
        merged.set(key, item);
      } else if (old.status !== "unknown" && item.status !== "unknown" && old.status !== item.status) {
        merged.set(key, { ...old, status: "unknown", source: `${old.source}, ${item.source}` });
      }
    }
    setDetections([...merged.values()]);
    setProgress(`${selectedFiles.length} Bilder verarbeitet · ${merged.size} Namen-Kandidaten`);
    setMessage(`${selectedFiles.length} Fotos wurden verarbeitet. Bitte die Erkennung vor dem Speichern kontrollieren.`);
  } catch (error) {
    setMessage("Fehler bei der Fotoauswertung: " + error.message);
  } finally {
    if (worker) await worker.terminate();
    setLoading(false);
  }
}

  function prepareRows() {
    if (!supabase) return;

    const registration = [...registrationDetections];
    const results = [...resultDetections];

    const names = new Map();

    [...registration, ...results].forEach(item => {
      const cleaned = cleanCandidateName(item.name);
      if (cleaned && !names.has(normalize(cleaned))) names.set(normalize(cleaned), cleaned);
    });

    // The manually maintained roster is authoritative. Never create players
    // from uncertain OCR fragments; only match them against existing players.
    const allPlayers = players;

    const resultNames = results.map(item => item.name);
    const combined = new Map();

    for (const item of registration) {
      const player = matchKnownPlayer(item.name, allPlayers);
      if (!player) continue;

      const appears = resultNames.some(name =>
        matchKnownPlayer(name, allPlayers)?.id === player.id
      );
      let outcome = "bench";
      if (item.status === "played") outcome = appears ? "played" : "absent";
      else if (item.status === "bench") outcome = appears ? "subbed_in" : "bench";
      else outcome = appears ? "played" : "bench";

      combined.set(player.id, {
        player,
        registration_status: "player",
        outcome,
        points: "",
        detectionNote: item.status === "unknown"
          ? "Symbol bitte prüfen"
          : ""
      });
    }

    // A player visible only in the result list is still an actual participant.
    for (const item of results) {
      const player = matchKnownPlayer(item.name, allPlayers);
      if (!player || combined.has(player.id)) continue;
      combined.set(player.id, {
        player,
        registration_status: "player",
        outcome: "played",
        points: "",
        detectionNote: "Nur im Ergebnisbild erkannt"
      });
    }

    if (!combined.size) {
      setMessage("Keine Spielernamen sicher erkannt. Bitte OCR-Text prüfen oder Namen manuell ergänzen.");
      return;
    }

    setEventRowsDraft([...combined.values()]);
    setPage("review");
  }

  const [eventRowsDraft, setEventRowsDraft] = useState([]);

  function changeDraft(id, field, value) {
    setEventRowsDraft(rows =>
      rows.map(row =>
        row.player.id === id
          ? { ...row, [field]: value }
          : row
      )
    );
  }

  async function saveEvent() {
    if (!supabase || !isAdmin) return;
    if (!eventRowsDraft.length) {
      setMessage("Keine Spieler erkannt.");
      return;
    }

    setLoading(true);

    const { data: duplicateEvents, error: duplicateCheckError } = await supabase
      .from("events")
      .select("id")
      .eq("title", title)
      .eq("event_date", eventDate)
      .eq("team", team);

    if (duplicateCheckError) {
      setMessage("Doppelprüfung fehlgeschlagen: " + duplicateCheckError.message);
      setLoading(false);
      return;
    }
    if (duplicateEvents?.length) {
      setMessage("Dieses Event mit Datum und Team ist bereits vorhanden. Bitte prüfe die vorhandenen Einträge, damit keine Statistik doppelt gezählt wird.");
      setLoading(false);
      return;
    }

    const { data: event, error } = await supabase
      .from("events")
      .insert({
        title,
        event_date: eventDate,
        team,
        registration_ocr: registrationText,
        result_ocr: resultText
      })
      .select()
      .single();

    if (error) {
      setMessage(error.message);
      setLoading(false);
      return;
    }

 const rows = eventRowsDraft.map(row => ({
  event_id: event.id,
  player_id: row.player.id,
  team: team,
  registration_status: row.registration_status,
  outcome: row.outcome,
  points: row.points === "" ? null : Number(row.points)
}));

    const { error: saveError } = await supabase
      .from("event_players").insert(rows);

    if (saveError) {
      setMessage(
        "Event wurde angelegt, aber Spielerdaten konnten nicht gespeichert werden: " +
        saveError.message
      );
    } else {
      setMessage("Dünenkampf erfolgreich gespeichert!");
      setRegistrationText("");
      setResultText("");
      setRegistrationDetections([]);
      setResultDetections([]);
      setEventRowsDraft([]);
      await loadData();
      setPage("dashboard");
    }

    setLoading(false);
  }

  async function addPlayer() {
    if (!supabase || !isAdmin || !newPlayer.trim()) return;

    const { error } = await supabase.from("players").insert({
      name: newPlayer.trim()
    });

    setMessage(error ? error.message : "Spieler hinzugefügt.");
    setNewPlayer("");
    await loadData();
  }

  async function addPlayerList() {
    if (!supabase || !isAdmin || !playerListText.trim()) return;
    const names = [...new Set(
      playerListText.split(/[\\n,;]+/).map(name => name.trim()).filter(Boolean)
    )];
    const existing = new Set(players.map(player => normalize(player.name)));
    const fresh = names.filter(name => !existing.has(normalize(name)));
    if (!fresh.length) {
      setMessage("Keine neuen Spielernamen gefunden.");
      return;
    }
    setLoading(true);
    const { error } = await supabase.from("players").insert(
      fresh.map(name => ({ name }))
    );
    if (error) {
      setMessage("Spielerliste konnte nicht vollständig gespeichert werden: " + error.message);
    } else {
      setMessage(fresh.length + " Spielernamen wurden hinzugefügt.");
      setPlayerListText("");
    }
    await loadData();
    setLoading(false);
  }

  const statistics = useMemo(() => {
    return players.map(player => {
      const rows = eventRows
        .filter(row => row.player_id === player.id)
        .sort((a, b) =>
          (a.events?.event_date || "").localeCompare(
            b.events?.event_date || ""
          )
        );

      const count = status =>
        rows.filter(row => row.outcome === status).length;

      const sequences = [
        ["played", "played"],
        ["subbed_in", "played"],
        ["bench", "bench"],
        ["absent", "absent"]
      ];

      const streaks = {};
      sequences.forEach(([key, target]) => {
        let current = 0;
        for (const row of rows) {
          if (row.outcome === target) current++;
          else current = 0;
        }
        streaks[key] = current;
      });

      return {
        player,
        played: count("played"),
        subbed: count("subbed_in"),
        bench: count("bench"),
        absent: count("absent"),
        streaks
      };
    });
  }, [players, eventRows]);

  function statusColor(stat) {
    if (stat.streaks.absent >= 3) return "#c43e43";
    if (stat.streaks.bench >= 3) return "#c58a18";
    if (stat.streaks.played >= 3) return "#168a55";
    return "#53647a";
  }

  if (!supabase) {
    return (
      <main className="shell">
        <h1>MyH – Dünenkampf Manager</h1>
        <p>Bitte Supabase URL und Publishable Key in .env eintragen.</p>
      </main>
    );
  }

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <div className="brand">MYH</div>
          <h1>Dünenkampf Manager</h1>
          <p>Allianz MyH · Server 5</p>
        </div>
        <Shield size={34} />
      </header>

      {message && (
        <div className="notice">
          {message}
          <button onClick={() => setMessage("")}>×</button>
        </div>
      )}

      <nav className="navigation">
        {[
          ["dashboard", "Übersicht"],
          ["players", "Spieler"],
          ...(isAdmin ? [["new", "Neues Event"]] : [])
        ].map(([id, label]) => (
          <button
            key={id}
            className={page === id ? "active" : ""}
            onClick={() => setPage(id)}
          >
            {label}
          </button>
        ))}
      </nav>

      <section className="panel">
        {page === "dashboard" && (
          <>
            <h2><Trophy /> Letzte Dünenkämpfe</h2>
            <div className="stats">
              <div><b>{events.length}</b><span>Events</span></div>
              <div><b>{players.length}</b><span>Spieler</span></div>
              <div><b>{eventRows.length}</b><span>Einträge</span></div>
            </div>

            {events.map(event => (
              <article className="event" key={event.id}>
                <b>{event.title}</b>
                <span>{event.event_date}</span>
              </article>
            ))}

            {events.length === 0 && <p>Noch keine Events gespeichert.</p>}
          </>
        )}

        {page === "players" && (
          <>
            <h2><Users /> Spielerstatistik</h2>
            <div className="tableWrap">
              <table>
                <thead>
                  <tr>
                    <th>Spieler</th>
                    <th>Einsätze</th>
                    <th>Eingewechselt</th>
                    <th>Ersatzbank</th>
                    <th>Nicht erschienen</th>
                  </tr>
                </thead>
                <tbody>
                  {statistics.map(stat => (
                    <tr key={stat.player.id}>
                      <td>
                        <span
                          className="dot"
                          style={{ background: statusColor(stat) }}
                        />
                        {stat.player.name}
                      </td>
                      <td>{stat.played}</td>
                      <td>{stat.subbed}</td>
                      <td>{stat.bench}</td>
                      <td>{stat.absent}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {isAdmin && (
              <>
                <div className="addPlayer">
                  <input
                    value={newPlayer}
                    onChange={e => setNewPlayer(e.target.value)}
                    placeholder="Neuen Spielernamen eingeben"
                  />
                  <button onClick={addPlayer}><Plus /> Hinzufügen</button>
                </div>
                <div className="addPlayer" style={{ display: "block", marginTop: 16 }}>
                  <label>Spielerliste einmalig einfügen (ein Name pro Zeile)</label>
                  <textarea
                    value={playerListText}
                    onChange={e => setPlayerListText(e.target.value)}
                    placeholder={"Spielername 1\\nSpielername 2\\nSpielername 3"}
                  />
                  <button onClick={addPlayerList} disabled={loading || !playerListText.trim()}>
                    <Plus /> Gesamte Liste hinzufügen
                  </button>
                </div>
              </>
            )}
          </>
        )}

        {page === "new" && isAdmin && (
          <>
            <h2><CalendarDays /> Neues Event</h2>

            
<label>Team auswählen</label>

<select
  value={team}
  onChange={e => setTeam(e.target.value)}
>
  <option value="Team 1">Team 1</option>
  <option value="Team 2">Team 2</option>
</select>

            <label>Eventname</label>
            <input value={title} onChange={e => setTitle(e.target.value)} />

            <label>Kampfdatum</label>
            <input
              type="date"
              value={eventDate}
              onChange={e => setEventDate(e.target.value)}
            />

           
<h3><Camera /> Anmeldungs-Screenshots</h3>

<p>
  Wähle alle Anmeldefotos für {team} gleichzeitig aus. Die App liest Namen und versucht,
  das grüne bzw. blaue Häkchen neben dem Personensymbol zu erkennen.
</p>

<input
  type="file"
  accept="image/*"
  multiple
  onChange={e =>
    scanImages(e.target.files, "registration")
  }
/>

{registrationProgress && (
  <p>{registrationProgress}</p>
)}
{registrationDetections.length > 0 && (
  <p className="detectionSummary">
    Erkannte Namen: {registrationDetections.map(item => `${item.name} (${item.status === "played" ? "Grün" : item.status === "bench" ? "Blau" : "Symbol prüfen"})`).join(" · ")}
  </p>
)}

<textarea
  value={registrationText}
  onChange={e => setRegistrationText(e.target.value)}
  placeholder="Erkannte Anmeldedaten aller Bilder"
/>

<h3><ImagePlus /> Ergebnis-Screenshots</h3>

<p>
  Wähle alle Ergebnisfotos für {team} gleichzeitig aus. Punkte und Rangplätze werden ignoriert;
  die Ergebnisbilder dienen nur zum Abgleich der Spielernamen.
</p>

<input
  type="file"
  accept="image/*"
  multiple
  onChange={e =>
    scanImages(e.target.files, "result")
  }
/>

{resultProgress && (
  <p>{resultProgress}</p>
)}
{resultDetections.length > 0 && (
  <p className="detectionSummary">
    Erkannte Namen: {resultDetections.map(item => item.name).join(" · ")}
  </p>
)}

<textarea
  value={resultText}
  onChange={e => setResultText(e.target.value)}
  placeholder="Erkannte Ergebnisse aller Bilder"
/>


            <button
              className="primary"
              disabled={loading}
              onClick={prepareRows}
            >
              <RefreshCw /> Spieler automatisch vergleichen
            </button>
          </>
        )}

        {page === "review" && isAdmin && (
          <>
            <h2>Erkennung überprüfen</h2>
            <p>
              Grün + im Ergebnis = Einsatz · Grün + nicht im Ergebnis = nicht erschienen.
              Blau + im Ergebnis = eingewechselt · Blau + nicht im Ergebnis = Ersatzbank.
              Bitte kontrolliere besonders Einträge mit Erkennungshinweis.
            </p>

            {eventRowsDraft.map(row => (
              <article className="reviewRow" key={row.player.id}>
                <b>{row.player.name}</b>
                {row.detectionNote && <small style={{ display: "block", color: "#b7791f", margin: "4px 0" }}>{row.detectionNote}</small>}
                <select
                  value={row.outcome}
                  onChange={e =>
                    changeDraft(row.player.id, "outcome", e.target.value)
                  }
                >
                  {Object.entries(statusLabels).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
                <label>Kampf-Punkte</label>
                <input
                  type="number"
                  min="0"
                  value={row.points}
                  onChange={e =>
                    changeDraft(row.player.id, "points", e.target.value)
                  }
                  placeholder="Optional"
                />
              </article>
            ))}

            <button className="primary" onClick={saveEvent} disabled={loading}>
              <Save /> Event speichern
            </button>
            <button onClick={() => setPage("new")}>Zurück</button>
          </>
        )}
      </section>

      <footer>
        <span>MyH · Server 5 · Version 1.0</span>
        {session ? (
          <button onClick={logout}><LogOut /> Abmelden</button>
        ) : (
          <button onClick={() => setPage("login")}><LogIn /> Admin-Login</button>
        )}
      </footer>


{page === "login" && (
  <section className="panel">
    <h2><Shield /> MyH Administrator-Login</h2>

    <p>
      Anmeldung für berechtigte Allianz-Administratoren.
    </p>

    <label>E-Mail-Adresse</label>
    <input
      type="email"
      placeholder="Administrator-E-Mail"
      value={email}
      onChange={e => setEmail(e.target.value)}
      autoComplete="username"
    />

    <label>Passwort</label>
    <input
      type="password"
      placeholder="Dein Passwort"
      value={password}
      onChange={e => setPassword(e.target.value)}
      autoComplete="current-password"
      onKeyDown={e => {
        if (e.key === "Enter") login();
      }}
    />

    <button
      className="primary"
      onClick={login}
      disabled={loading}
    >
      <LogIn /> Sicher anmelden
    </button>
  </section>
)}


      {loading && <div className="loading">Bitte warten ...</div>}
    </main>
  );
}
