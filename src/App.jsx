
import React, { useEffect, useMemo, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { createWorker } from "tesseract.js";
import {
  Shield, Users, Camera, Trophy, CalendarDays,
  LogIn, LogOut, RefreshCw, Plus, Save,
  ImagePlus, ChartNoAxesCombined
} from "lucide-react";

const supabase =
  import.meta.env.VITE_SUPABASE_URL &&
  import.meta.env.VITE_SUPABASE_ANON_KEY
    ? createClient(
        import.meta.env.VITE_SUPABASE_URL,
        import.meta.env.VITE_SUPABASE_ANON_KEY
      )
    : null;

const initialNames = [
  "Mitthrawnnouro",
  "Smokingbuddha",
  "Rotti",
  "Dönk",
  "Danarchy"
];

const statusLabels = {
  played: "Gespielt",
  subbed_in: "Eingewechselt",
  bench: "Ersatzbank",
  absent: "Nicht teilgenommen"
};

const colors = {
  played: "#168a55",
  subbed_in: "#2475d2",
  bench: "#c58a18",
  absent: "#c43e43"
};

function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]/g, "");
}

function findNames(text, players) {
  const normalizedText = normalize(text);
  return players.filter(p =>
    normalizedText.includes(normalize(p.name))
  );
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
  const [newPlayer, setNewPlayer] = useState("");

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

  const setProgress = type === "registration"
    ? setRegistrationProgress
    : setResultProgress;

  const setText = type === "registration"
    ? setRegistrationText
    : setResultText;

  setText("");
  setProgress("Vorbereitung ...");

  let worker;

  try {
    worker = await createWorker("deu+eng");

    let combinedText = "";

    for (let i = 0; i < selectedFiles.length; i++) {
      const file = selectedFiles[i];

      setProgress(
        `Bild ${i + 1} von ${selectedFiles.length}: ${file.name}`
      );

      const result = await worker.recognize(file);

      combinedText +=
        `\n\n--- BILD ${i + 1}: ${file.name} ---\n` +
        result.data.text;

      setText(combinedText);
    }

    setProgress(
      `${selectedFiles.length} Bilder erfolgreich ausgelesen`
    );

    setMessage(
      `${selectedFiles.length} Fotos wurden erfolgreich verarbeitet.`
    );

  } catch (error) {
    setMessage("Fehler bei der Fotoauswertung: " + error.message);
  } finally {
    if (worker) await worker.terminate();
    setLoading(false);
  }
}


  function prepareRows() {
    const registered = findNames(registrationText, players);
    const appeared = findNames(resultText, players);

    const combined = new Map();

    registered.forEach(player => {
      combined.set(player.id, {
        player,
        registration_status: "player",
        outcome: appeared.some(p => p.id === player.id)
          ? "played"
          : "bench",
        points: ""
      });
    });

    appeared.forEach(player => {
      if (!combined.has(player.id)) {
        combined.set(player.id, {
          player,
          registration_status: "player",
          outcome: "played",
          points: ""
        });
      }
    });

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

    const { data: event, error } = await supabase
      .from("events")
      .insert({
        title,
        event_date: eventDate,
        team: "Team 1",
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
                    <th>Wechsel</th>
                    <th>Bank</th>
                    <th>Nicht dabei</th>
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
              <div className="addPlayer">
                <input
                  value={newPlayer}
                  onChange={e => setNewPlayer(e.target.value)}
                  placeholder="Neuen Spielernamen eingeben"
                />
                <button onClick={addPlayer}><Plus /> Hinzufügen</button>
              </div>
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

            <h3><Camera /> Anmeldungs-Screenshot</h3>
            <input
              type="file"
              accept="image/*"
              onChange={e => scanImage(e.target.files[0], "registration")}
            />
            <textarea
              value={registrationText}
              onChange={e => setRegistrationText(e.target.value)}
              placeholder="Erkannter Anmeldetext – hier kontrollieren oder korrigieren"
            />

            <h3><ImagePlus /> Ergebnis-Screenshot</h3>
            <input
              type="file"
              accept="image/*"
              onChange={e => scanImage(e.target.files[0], "result")}
            />
            <textarea
              value={resultText}
              onChange={e => setResultText(e.target.value)}
              placeholder="Erkannter Ergebnistexte – hier kontrollieren oder korrigieren"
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
              Angemeldete Spieler ohne Ergebnisfund werden zunächst
              als Ersatzbank vorgeschlagen. Bitte kontrolliere die
              Zuordnung vor dem Speichern.
            </p>

            {eventRowsDraft.map(row => (
              <article className="reviewRow" key={row.player.id}>
                <b>{row.player.name}</b>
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
