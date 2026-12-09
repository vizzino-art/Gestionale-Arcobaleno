// Logica di composizione ordine: conversione in unità di confezione,
// calcolo omaggi, data di consegna, messaggio WhatsApp.
// Funzioni pure, senza dipendenze da Supabase, per poterle testare facilmente.

import type { Prodotto } from "./types";

export type RigaOrdine = {
  prodotto: Prodotto;
  fabbisogno: number; // nell'unità di magazzino (vedi unitaMagazzino), obiettivo - magazzino, mai negativo
  quantitaOrdine: number; // quantità da ordinare (pagata), nell'unità mostrata
  quantitaOmaggio: number; // quantità in più ricevuta gratis, stessa unità
  unitaMostrata: string; // um_confezione se presente, altrimenti um
  // true se questa riga viene da "quantita_fissa_ordine" (ordine fisso,
  // vedi sotto) invece che dal calcolo Obiettivo - Magazzino.
  fisso: boolean;
};

export type ObiettivoEffettivo = {
  valore: number | null;
  campo: "quantita_obiettivo" | "obiettivo_martedi" | "obiettivo_sabato";
};

/**
 * Obiettivo da usare per questo prodotto (4/11, richiesto da Mauro per la
 * mozzarella di Caseificio Gioachin: consegna sia martedì che sabato, con
 * bisogni diversi — 25 kg per il martedì, 75 kg per il sabato).
 *
 * (15/11, corretto dopo segnalazione di Mauro: la prima versione usava il
 * campo del giorno speciale SOLO se oggi era esattamente quel giorno —
 * controllando Ordina/Giro una domenica, ad es., non c'era alcun obiettivo
 * di riferimento, quindi niente da ordinare, anche se la consegna di
 * martedì andava comunque preparata. Ora si usa sempre il campo del
 * prossimo giorno speciale più vicino, contando anche oggi stesso — così
 * si può controllare/preparare l'ordine in un giorno qualsiasi della
 * settimana, non solo il giorno esatto della consegna.)
 *
 * Se nessuno dei due campi è compilato (prodotto senza obiettivi per
 * giorno specifico), usa sempre "quantita_obiettivo" come prima. Il
 * "campo" restituito dice anche quale campo modificare se Mauro tocca
 * "Obiettivo" in Ordina/Giro (vedi modificaObiettivo() lì).
 */
export function obiettivoEffettivo(prodotto: Prodotto, oggi: Date = new Date()): ObiettivoEffettivo {
  const giorno = oggi.getDay(); // 0=domenica ... 2=martedì ... 6=sabato
  const giorniAlMartedi = (2 - giorno + 7) % 7;
  const giorniAlSabato = (6 - giorno + 7) % 7;

  // Il giorno speciale più vicino vince (a parità — impossibile qui,
  // martedì e sabato non cadono mai nello stesso giorno — vincerebbe
  // comunque martedì); se il suo campo non è compilato, prova l'altro
  // prima di arrendersi all'obiettivo normale.
  const ordineTentativi: Array<"obiettivo_martedi" | "obiettivo_sabato"> =
    giorniAlMartedi <= giorniAlSabato
      ? ["obiettivo_martedi", "obiettivo_sabato"]
      : ["obiettivo_sabato", "obiettivo_martedi"];

  for (const campo of ordineTentativi) {
    const valore = prodotto[campo];
    if (valore != null) return { valore, campo };
  }

  return { valore: prodotto.quantita_obiettivo, campo: "quantita_obiettivo" };
}

/**
 * Unità in cui sono espressi obiettivo/magazzino per questo prodotto:
 * di norma "um" (es. kg), ma se magazzino_in_confezione è attivo diventa
 * "um_confezione" (es. sacchi) — il prezzo resta comunque tracciato in "um".
 */
export function unitaMagazzino(prodotto: Prodotto): string {
  if (prodotto.conta_a_pezzi) {
    return prodotto.um_pezzo || "pz";
  }
  if (prodotto.magazzino_in_confezione) {
    return prodotto.um_confezione || prodotto.um || "";
  }
  return prodotto.um || "";
}

/**
 * Calcola cosa ordinare per un prodotto dato obiettivo/magazzino/omaggi.
 * Ritorna null se non c'è fabbisogno (magazzino già sufficiente) o dati insufficienti.
 */
export function calcolaOrdine(prodotto: Prodotto): RigaOrdine | null {
  // Ordine fisso (4/11): salta del tutto il calcolo Obiettivo - Magazzino,
  // vedi commento su "quantita_fissa_ordine" in src/lib/types.ts.
  const fisso = prodotto.quantita_fissa_ordine != null;
  let fabbisogno: number;
  if (fisso) {
    fabbisogno = Math.max(prodotto.quantita_fissa_ordine ?? 0, 0);
  } else {
    const obiettivo = obiettivoEffettivo(prodotto).valore ?? 0;
    const magazzino = prodotto.magazzino_attuale ?? 0;
    fabbisogno = Math.max(obiettivo - magazzino, 0);
  }

  if (fabbisogno <= 0) return null;

  let unitaMostrata = prodotto.um_confezione || prodotto.um || "";

  // Passo 1: se c'è una vera conversione in confezioni (es. PZ -> CT),
  // arrotonda sempre per eccesso (mai ordinare meno di quanto serve).
  // Se il prodotto si ordina già nella sua unità finale (es. KG, CS),
  // lascia il fabbisogno com'è, decimali compresi.
  // Se magazzino_in_confezione è attivo, obiettivo/magazzino sono già
  // espressi in unità di confezione (es. sacchi): niente da convertire,
  // solo arrotondare per eccesso nel caso arrivino valori non interi.
  // Se conta_a_pezzi è attivo (es. polenta/uova/olio: si conta il
  // magazzino a pezzi ma si compra solo a cartone intero), è l'opposto:
  // obiettivo/magazzino sono in pezzi, pezzi_per_confezione dice quanti
  // pezzi ci sono in un'unità di acquisto, e si ordina sempre nell'unità
  // di acquisto intera (es. CT) — mai una frazione di cartone, il prezzo
  // resta quello del cartone.
  let necessario = fabbisogno;
  if (prodotto.conta_a_pezzi) {
    unitaMostrata = prodotto.um || "";
    necessario =
      prodotto.pezzi_per_confezione && prodotto.pezzi_per_confezione > 0
        ? Math.ceil(fabbisogno / prodotto.pezzi_per_confezione)
        : Math.ceil(fabbisogno);
  } else if (prodotto.magazzino_in_confezione) {
    necessario = Math.ceil(fabbisogno);
  } else if (prodotto.pezzi_per_confezione && prodotto.pezzi_per_confezione > 0) {
    necessario = Math.ceil(fabbisogno / prodotto.pezzi_per_confezione);
  }

  // Passo 2: se c'è un accordo omaggio ("ogni X ordinate, Y gratis"),
  // sfrutta al massimo i blocchi completi per minimizzare quanto si paga,
  // e paga a prezzo pieno solo il resto che non completa un blocco.
  const ogni = prodotto.omaggio_ogni ?? 0;
  const gratis = prodotto.omaggio_gratis ?? 0;

  if (ogni > 0 && gratis > 0) {
    const blocco = ogni + gratis;
    const blocchiCompleti = Math.floor(necessario / blocco);
    const resto = necessario - blocchiCompleti * blocco;
    const quantitaOrdine = blocchiCompleti * ogni + resto;
    const quantitaOmaggio = blocchiCompleti * gratis;
    return { prodotto, fabbisogno, quantitaOrdine, quantitaOmaggio, unitaMostrata, fisso };
  }

  return { prodotto, fabbisogno, quantitaOrdine: necessario, quantitaOmaggio: 0, unitaMostrata, fisso };
}

const GIORNI_NOME = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];

/**
 * Prossima data di consegna per un fornitore, dato giorno_consegna (1=lunedì...7=domenica).
 * Sempre nel futuro, mai la data di oggi stessa.
 */
export function prossimaConsegna(giornoConsegna: number, oggi: Date = new Date()): Date {
  const targetJs = giornoConsegna === 7 ? 0 : giornoConsegna; // JS: 0=domenica
  const d = new Date(oggi);
  d.setHours(0, 0, 0, 0);
  let diff = (targetJs - d.getDay() + 7) % 7;
  if (diff === 0) diff = 7; // mai oggi stesso
  d.setDate(d.getDate() + diff);
  return d;
}

export function formattaDataBreve(d: Date): string {
  return `${GIORNI_NOME[d.getDay()]} ${d.getDate().toString().padStart(2, "0")}/${(d.getMonth() + 1).toString().padStart(2, "0")}`;
}

/**
 * "Capitalizza" un testo: prima lettera maiuscola, il resto minuscolo
 * (es. "MOZZARELLA PIZZA" -> "Mozzarella pizza") — molte descrizioni/UM
 * arrivano tutte in maiuscolo dal parsing delle fatture, il che rende il
 * messaggio WhatsApp finale difficile da leggere (14/12, richiesto da Mauro).
 */
function capitalizza(testo: string): string {
  const pulito = testo.trim();
  if (!pulito) return pulito;
  return pulito.charAt(0).toUpperCase() + pulito.slice(1).toLowerCase();
}

/**
 * Testo del messaggio WhatsApp per l'ordine a un fornitore.
 * Formato "codice articolo (se presente) quantità UM descrizione", con UM e
 * descrizione sempre "capitalizzate" (prima lettera maiuscola, resto
 * minuscolo) invece che riportate tali e quali — molti dati arrivano tutti
 * in maiuscolo dal parsing delle fatture (14/12, richiesto da Mauro).
 * Le righe sono sempre in ordine alfabetico per descrizione nel messaggio
 * finale, indipendentemente dall'ordine di visualizzazione a schermo
 * (quello personalizzato con le frecce ▲▼ serve solo per trovare
 * velocemente i prodotti mentre si compila l'ordine). Il messaggio chiude
 * sempre con un ringraziamento (14/12, richiesto da Mauro).
 */
export function formattaMessaggioWhatsApp(
  fornitoreNome: string,
  giornoConsegna: number | null,
  righe: RigaOrdine[]
): string {
  const intestazione = giornoConsegna
    ? `Ordine ${fornitoreNome} - consegna ${formattaDataBreve(prossimaConsegna(giornoConsegna))}`
    : `Ordine ${fornitoreNome}`;

  const righeAlfabetiche = [...righe].sort((a, b) =>
    a.prodotto.descrizione.localeCompare(b.prodotto.descrizione, "it")
  );

  const corpo = righeAlfabetiche
    .map((r) => {
      // Codice normale; asterischi prima e dopo quantità+UM (non il codice)
      // per renderli in grassetto su WhatsApp — su suggerimento di un
      // rappresentante, più utile avere in evidenza quanto ordinare
      // (14/12, richiesto da Mauro).
      const codice = r.prodotto.codice_articolo ? `${r.prodotto.codice_articolo} ` : "";
      const base = `${codice}*${r.quantitaOrdine} ${capitalizza(r.unitaMostrata)}* ${capitalizza(r.prodotto.descrizione)}`;
      return r.quantitaOmaggio > 0 ? `${base} (+${r.quantitaOmaggio} omaggio)` : base;
    })
    .join("\n");

  return `${intestazione}\n\n${corpo}\n\nGrazie!`;
}

/**
 * Normalizza un numero di telefono italiano per un link wa.me
 * (aggiunge il prefisso internazionale 39 se manca).
 */
export function numeroWhatsApp(telefono: string): string {
  const cifre = telefono.replace(/\D/g, "");
  if (cifre.startsWith("39")) return cifre;
  return `39${cifre}`;
}

export function linkWhatsApp(telefono: string, testo: string): string {
  return `https://wa.me/${numeroWhatsApp(telefono)}?text=${encodeURIComponent(testo)}`;
}
