/**
 * Gestor de correus EE — backend unificat.
 * Substitueix Benvinguda.gs, Enviament.gs i Trigger.gs.
 *
 * Fa servir DOS Google Sheets diferents, cadascun amb el seu propi sheetId
 * enviat des del frontend:
 *  - "Excel oficial" (Dashboard): el full de seguiment real de l'alumnat
 *    (una sola pestanya vàlida, la primera — la resta, com INSTRUCCIONS,
 *    EMPRESES, etc., s'ignoren). Estructura definida a ROSTER_COLUMNS.
 *  - "Enviar correus": el full "Enviament"/"Plantilles"/"Registre" per
 *    disparar correus amb plantilles (trigger diari + enviament manual).
 *
 * Conté dos camins d'execució que comparteixen la mateixa lògica d'enviament:
 *  - El trigger diari / menú del propi Google Sheet (onOpen, enviament) — actua
 *    sobre el full "Enviar correus" al qual estigui lligat el projecte.
 *  - L'API web (doGet/doPost) que fa servir la web externa (GitHub Pages) via fetch.
 */

// ==== CONSTANTS ====

const SHEETS = { ENVIAMENT: 'Enviament', PLANTILLES: 'Plantilles', REGISTRE: 'Registre', PROGRAMATS: 'Programats' };

// Índexs 0-based dins la fila A:P llegida d'"Enviament".
const BLOCS = [
  { casella: 4, plantilla: 5, adjunt: 6, data: 7 },    // Bloc 1 "Contacte inicial" (E-H)
  { casella: 8, plantilla: 9, adjunt: 10, data: 11 },  // Bloc 2 "Seguiment" (I-L)
  { casella: 12, plantilla: 13, adjunt: 14, data: 15 } // Bloc 3 "Valoració final" (M-P)
];

const ACCIONS_MUTABLES = ['updateCell', 'updateCells', 'enviarCorreu', 'configurarFull', 'configurarFullOficial', 'insertRow', 'crearConveni', 'deleteConveni', 'updatePlantilla', 'updateAlumneTutor', 'programarEnviaments', 'updateProgramat', 'deleteProgramat', 'processarEnviamentsAra'];

// Subconjunt d'ACCIONS_MUTABLES que NO agafa el candicat global de doPost
// (vegeu el comentari a doPost): enviar correus pot trigar molts segons
// (Gmail + adjunts de Drive) i no té sentit que cap altra edició s'hagi
// d'esperar tot aquest temps.
const ACCIONS_LOCK_CURT = ['enviarCorreu', 'programarEnviaments', 'processarEnviamentsAra'];

// Mapa de visualització (Plantilles!C fa servir aquest text amb majúscules/accents;
// cargarPlantilles_ ho normalitza tot a minúscules per fer-hi coincidències).
const DESTINATARI_DISPLAY = { 'tutor/a': 'Tutor/a', alumnat: 'Alumnat', 'ambdós': 'Ambdós' };

// ==== MENÚ / ONOPEN (full lligat) ====

function onOpen() {
  const ui = SpreadsheetApp.getUi();
  const userProps = PropertiesService.getUserProperties();
  const scriptProps = PropertiesService.getScriptProperties();

  ui.createMenu('Enviaments')
    .addItem('Enviar ara', 'enviament')
    .addItem('Tutorial', 'mostrarTutorial')
    .addItem('Esborrar historial', 'esborrarHistorial')
    .addSeparator()
    .addItem('Configuració inicial', 'configurarFullEnviament')
    .addItem("Copiar URL de l'aplicació web", 'mostrarUrlAplicacio')
    .addToUi();

  const jaMostrat = userProps.getProperty('benvingudaMostrada');
  if (!jaMostrat) {
    ui.alert(
      'Benvingut/da!',
      'Abans de començar, et recomanem llegir el tutorial que trobaràs al menú "Enviaments".\n\n' +
      contacteText_('Si tens qualsevol dubte, pots escriure a ', '.\n\n') +
      'Espero que us sigui útil aquesta eina!',
      ui.ButtonSet.OK
    );
    userProps.setProperty('benvingudaMostrada', 'sí');
  }

  const triggerJaCreat = scriptProps.getProperty('triggerEnviamentCreat');
  if (!triggerJaCreat) {
    crearTriggerCadaDia_8h();
    scriptProps.setProperty('triggerEnviamentCreat', 'sí');
  }
}

// Correu de contacte que es mostra als missatges del menú del Sheet. Es llegeix
// de la Script Property CONTACT_EMAIL (en lloc d'estar escrit al codi, que és
// públic al repositori); si no s'ha configurat, el text de contacte no surt.
function contacteText_(abans, despres) {
  const correu = PropertiesService.getScriptProperties().getProperty('CONTACT_EMAIL');
  return correu ? abans + correu + despres : '';
}

function mostrarTutorial() {
  SpreadsheetApp.getUi().alert(
    'Tutorial ràpid',
    'Full "Enviament": marca la casella ✅ del bloc que vulguis enviar (Contacte inicial / Seguiment / ' +
    'Valoració final), escriu el nom exacte de la plantilla i, si cal, un o més enllaços de Drive separats per comes.\n\n' +
    'Full "Plantilles": defineix el cos de cada correu amb els marcadors {{nombreAlumno}}, {{correoAlumno}}, ' +
    '{{nombreTutor}}, {{correoTutor}} i {{anyAcademic}}.\n\n' +
    "Cada dia a les 8:00 s'envien automàticament els correus marcats. També pots fer-ho ara des del menú " +
    '"Enviaments > Enviar ara".' + contacteText_('\n\nDubtes: ', ''),
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function esborrarHistorial() {
  const ui = SpreadsheetApp.getUi();
  const resposta = ui.alert(
    'Esborrar historial',
    'Això eliminarà totes les files del full "Registre" (es mantindrà la capçalera). Vols continuar?',
    ui.ButtonSet.YES_NO
  );
  if (resposta !== ui.Button.YES) return;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const hoja = ss.getSheetByName(SHEETS.REGISTRE);
  if (hoja && hoja.getLastRow() > 1) {
    hoja.deleteRows(2, hoja.getLastRow() - 1);
  }
  ui.alert('Historial esborrat.');
}

function mostrarUrlAplicacio() {
  let url = 'No desplegada encara';
  try { url = ScriptApp.getService().getUrl(); } catch (err) { /* no deployment yet */ }
  SpreadsheetApp.getUi().alert("URL de l'aplicació web", url, SpreadsheetApp.getUi().ButtonSet.OK);
}

// ==== TRIGGER DIARI ====

function crearTriggerCadaDia_8h() {
  const triggers = ScriptApp.getProjectTriggers();
  for (let t of triggers) {
    if (t.getHandlerFunction() === 'enviament') {
      ScriptApp.deleteTrigger(t);
    }
  }
  ScriptApp.newTrigger('enviament')
    .timeBased()
    .atHour(8)
    .everyDays(1)
    .create();
  Logger.log('✅ Trigger diari a les 8:00 creat automàticament.');
}

// ==== ENVIAMENT (camí legacy: trigger diari / menú "Enviar ara") ====

// El trigger diari no ha de dependre de "a quin Sheet està físicament lligat
// el projecte" (SpreadsheetApp.getActiveSpreadsheet()) — si el projecte
// s'hagués lligat a una còpia diferent del full d'"Enviar correus" del que
// fas servir realment a la web, el trigger s'executaria sense error però
// mirant un full equivocat, sense enviar res i sense que es noti enlloc.
// Per evitar-ho, es fa servir explícitament l'Script Property
// ENVIAMENT_SHEET_ID (el mateix sheetId que tens enganxat a la web); si no
// està configurada, es manté el comportament antic com a compatibilitat.
function obtenirSpreadsheetEnviament_() {
  const id = PropertiesService.getScriptProperties().getProperty('ENVIAMENT_SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  return SpreadsheetApp.getActiveSpreadsheet();
}

function enviament() {
  try {
    processarEnviaments_(obtenirSpreadsheetEnviament_());
  } catch (err) {
    notificarProblemes_(['El trigger diari ha fallat abans de poder processar res: ' + err.message]);
    throw err;
  }
}

// El full "Enviament" pot no tenir encara físicament columnes fins la P (p.ex.
// abans d'executar configurarFullEnviament per primer cop): les operacions de
// lectura/escriptura amb getRange fallarien ("exceeds grid limits") si el full
// és més petit del que esperem. Aquesta funció l'eixampla si cal.
function assegurarColumnes_(hoja, num) {
  const actuals = hoja.getMaxColumns();
  if (actuals < num) hoja.insertColumnsAfter(actuals, num - actuals);
}

// Columna Q (17a) opcional amb el cognom de l'alumne/a; es combina amb la
// columna A ("Nom alumne/a") perquè el picker i els correus mostrin nom i
// cognoms sense haver de canviar cap dels marcadors existents.
function construirInfoAlumne_(fila) {
  const nom = fila[0] ? String(fila[0]).trim() : '';
  const cognoms = fila[16] ? String(fila[16]).trim() : '';
  return {
    nomAlumne: cognoms ? (nom + ' ' + cognoms) : nom,
    correuAlumne: fila[1],
    nomTutor: fila[2],
    correuTutor: fila[3]
  };
}

function processarEnviaments_(ss) {
  const hoja = ss.getSheetByName(SHEETS.ENVIAMENT);
  assegurarColumnes_(hoja, 17);
  const hojaPlantilles = ss.getSheetByName(SHEETS.PLANTILLES);
  const hojaRegistro = prepararHojaRegistro_(ss);
  const assumpteBase = obtenirAssumpteBase_(hojaPlantilles);
  const plantilles = cargarPlantilles_(hojaPlantilles);

  const last = hoja.getLastRow();
  if (last < 2) return;
  const dades = hoja.getRange(2, 1, last - 1, 17).getValues();
  const ara = new Date();
  const problemes = [];

  for (let i = 0; i < dades.length; i++) {
    const fila = dades[i];
    const infoAlumne = construirInfoAlumne_(fila);

    BLOCS.forEach(function (bloc) {
      const casellaMarcada = fila[bloc.casella];
      const plantillaKey = fila[bloc.plantilla];
      const adjuntsStr = fila[bloc.adjunt];
      const dataEnviament = fila[bloc.data];

      if (!casellaMarcada || !plantillaKey) return;
      if (dataEnviament instanceof Date && dataEnviament > ara) return;

      const plantillaObj = plantilles[String(plantillaKey).trim().toLowerCase()];
      if (!plantillaObj || !plantillaObj.cos) {
        Logger.log('Fila ' + (i + 2) + ' plantilla "' + plantillaKey + '" no trobada.');
        problemes.push('Fila ' + (i + 2) + ': plantilla "' + plantillaKey + '" no trobada.');
        return;
      }

      const assumpte = substituirPlaceholders_(assumpteBase, infoAlumne);
      const cos = substituirPlaceholders_(plantillaObj.cos, infoAlumne);

      const resultat = enviarCorreuCore_({
        dades: infoAlumne,
        plantillaObj: plantillaObj,
        assumpte: assumpte,
        cos: cos,
        adjuntsStr: adjuntsStr,
        hojaRegistro: hojaRegistro,
        plantillaNom: String(plantillaKey).trim()
      });

      resultat.avisos.forEach(function (avis) { problemes.push('Fila ' + (i + 2) + ': ' + avis); });

      if (resultat.errors.length === 0) {
        marcarEnviatBloc_(hoja, i + 2, bloc);
      } else {
        resultat.errors.forEach(function (err) {
          problemes.push('Fila ' + (i + 2) + ' (' + (err.destinatari || 'sense destinatari') + '): ' + err.error);
        });
      }
    });
  }

  const problemesProgramats = processarProgramats_(ss, hoja, hojaPlantilles, hojaRegistro, plantilles);
  problemes.push.apply(problemes, problemesProgramats);

  if (problemes.length) notificarProblemes_(problemes);
  return { problemes: problemes };
}

// Acció manual des de la web: força ara mateix el mateix processament que fa
// el trigger diari (blocs clàssics "Enviament" + cua "Programats"), però
// sobre el sheetId exacte que hi ha enganxat al navegador. Útil per no haver
// d'esperar a les 8:00, i també com a "xarxa de seguretat" si el projecte
// d'Apps Script no estigués lligat exactament a aquest mateix full (el
// trigger fa servir SpreadsheetApp.getActiveSpreadsheet(), que és sempre el
// full on està lligat el projecte, no el sheetId triat a la web).
function accioProcessarEnviamentsAra_(ss) {
  return processarEnviaments_(ss);
}

// Envia una plantilla a un alumne (assumpte/cos generats a partir dels
// marcadors, sense overrides) i, si la plantilla coincideix amb un dels 3
// blocs clàssics, en marca la casella/data com si s'hagués enviat des del
// full. Compartit entre l'enviament manual des de la web i la cua de
// "Programats".
function enviarPlantillaPerAlumne_(hoja, hojaPlantilles, hojaRegistro, plantilles, alumneRow, dades, plantillaNom, adjuntsStr) {
  const plantillaObj = plantilles[String(plantillaNom || '').trim().toLowerCase()];
  if (!plantillaObj) { const e = new Error('Plantilla no trobada: ' + plantillaNom); e.code = 'NOT_FOUND'; throw e; }

  const assumpte = substituirPlaceholders_(obtenirAssumpteBase_(hojaPlantilles), dades);
  const cos = substituirPlaceholders_(plantillaObj.cos, dades);

  const resultat = enviarCorreuCore_({
    dades: dades, plantillaObj: plantillaObj, assumpte: assumpte, cos: cos,
    adjuntsStr: adjuntsStr || '', hojaRegistro: hojaRegistro, plantillaNom: String(plantillaNom).trim()
  });

  if (resultat.errors.length === 0 && alumneRow) {
    const blocIdx = detectarBlocPerPlantilla_(plantillaNom);
    if (blocIdx !== -1) {
      marcarEnviatBloc_(hoja, alumneRow, BLOCS[blocIdx]);
    }
  }
  return resultat;
}

// ==== COLA D'ENVIAMENTS PROGRAMATS ("Programats") ====
// Permet triar diverses plantilles per a un alumne, cadascuna amb la seva
// pròpia data. Les que ja toquen (data buida o passada) s'envien a l'instant;
// la resta queden pendents i el trigger diari (8:00) les processa quan arriba
// el dia. Evita dependre de triggers individuals (límit de 20 per projecte).

function prepararHojaProgramats_(ss) {
  let hoja = ss.getSheetByName(SHEETS.PROGRAMATS);
  if (!hoja) {
    hoja = ss.insertSheet(SHEETS.PROGRAMATS);
    hoja.appendRow(['Fila alumne', 'Nom alumne', 'Plantilla', 'Data programada', 'Adjunts', 'Estat', 'Data creació']);
  }
  return hoja;
}

// Llista tots els correus programats (per a la vista "Veure programats" de la web).
function obtenirProgramats_(ss) {
  const hoja = prepararHojaProgramats_(ss);
  const last = hoja.getLastRow();
  if (last < 2) return { items: [] };
  const dades = hoja.getRange(2, 1, last - 1, 7).getValues();
  const items = dades.map(function (fila, i) {
    const data = fila[3];
    const dataCreacio = fila[6];
    return {
      row: i + 2,
      alumneRow: fila[0],
      nomAlumne: fila[1],
      plantillaNom: fila[2],
      data: data instanceof Date ? Utilities.formatDate(data, Session.getScriptTimeZone(), 'yyyy-MM-dd') : '',
      adjunts: fila[4],
      estat: fila[5],
      dataCreacio: dataCreacio instanceof Date ? Utilities.formatDate(dataCreacio, Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm') : ''
    };
  });
  return { items: items };
}

// Edita la data (i opcionalment els adjunts) d'un correu programat encara
// pendent. No es permet editar-ne un que ja s'hagi enviat o hagi fallat.
// Data/Adjunts/Estat són contigües (columnes 4-6): es llegeixen les tres de
// cop (abans calia una crida només per comprovar l'estat) i, si cal
// escriure, Data i Adjunts es desen també amb una sola crida setValues().
function actualitzarProgramat_(ss, payload) {
  const hoja = prepararHojaProgramats_(ss);
  const row = Number(payload.row);
  if (!row || row < 2 || row > hoja.getLastRow()) { const e = new Error('Fila no vàlida'); e.code = 'BAD_REQUEST'; throw e; }

  const actual = hoja.getRange(row, 4, 1, 3).getValues()[0]; // [Data, Adjunts, Estat]
  if (actual[2] !== 'Pendent') { const e = new Error('Només es poden editar correus programats que encara estan pendents'); e.code = 'BAD_REQUEST'; throw e; }

  if (payload.data === undefined && payload.adjunts === undefined) return { ok: true };
  const novaData = payload.data !== undefined ? (payload.data ? new Date(payload.data + 'T00:00:00') : '') : actual[0];
  const nousAdjunts = payload.adjunts !== undefined ? payload.adjunts : actual[1];
  hoja.getRange(row, 4, 1, 2).setValues([[novaData, nousAdjunts]]);
  return { ok: true };
}

// Elimina una fila de "Programats" (cancel·la un enviament programat).
function eliminarProgramat_(ss, payload) {
  const hoja = prepararHojaProgramats_(ss);
  const row = Number(payload.row);
  if (!row || row < 2 || row > hoja.getLastRow()) { const e = new Error('Fila no vàlida'); e.code = 'BAD_REQUEST'; throw e; }
  hoja.deleteRow(row);
  return { ok: true };
}

// Afegeix una fila a "Programats" amb un candicat curt (mateix motiu que
// registrarEnvio_/marcarEnviatBloc_: no s'ha de mantenir agafat mentre dura
// cap enviament de Gmail).
function afegirProgramat_(hojaProgramats, filaValors) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    hojaProgramats.appendRow(filaValors);
  } finally {
    lock.releaseLock();
  }
}

// Marca el resultat ('Enviat' o 'Error: ...') d'una fila de "Programats",
// amb el mateix candicat curt.
function marcarResultatProgramat_(hojaProgramats, filaNum, valor) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    hojaProgramats.getRange(filaNum, 6).setValue(valor);
  } finally {
    lock.releaseLock();
  }
}

function processarProgramats_(ss, hoja, hojaPlantilles, hojaRegistro, plantilles) {
  const hojaProgramats = prepararHojaProgramats_(ss);
  const last = hojaProgramats.getLastRow();
  const problemes = [];
  if (last < 2) return problemes;

  const files = hojaProgramats.getRange(2, 1, last - 1, 7).getValues();
  const ara = new Date();

  files.forEach(function (fila, i) {
    const filaNum = i + 2;
    if (fila[5] !== 'Pendent') return;
    const dataProgramada = fila[3];
    if (dataProgramada instanceof Date && dataProgramada > ara) return;

    const alumneRow = fila[0];
    const plantillaNom = fila[2];
    const adjuntsStr = fila[4];

    try {
      const filaAlumne = hoja.getRange(alumneRow, 1, 1, 17).getValues()[0];
      const dades = construirInfoAlumne_(filaAlumne);
      const resultat = enviarPlantillaPerAlumne_(hoja, hojaPlantilles, hojaRegistro, plantilles, alumneRow, dades, plantillaNom, adjuntsStr);
      if (resultat.errors.length === 0) {
        marcarResultatProgramat_(hojaProgramats, filaNum, 'Enviat');
      } else {
        const missatge = resultat.errors.map(function (e) { return e.error; }).join('; ');
        marcarResultatProgramat_(hojaProgramats, filaNum, 'Error: ' + missatge);
        problemes.push('Programat fila ' + filaNum + ': ' + missatge);
      }
    } catch (err) {
      marcarResultatProgramat_(hojaProgramats, filaNum, 'Error: ' + err.message);
      problemes.push('Programat fila ' + filaNum + ': ' + err.message);
    }
  });

  return problemes;
}

// Acció web: rep diverses {plantillaNom, data} per a un mateix alumne. Les
// que toquen ja (sense data o data <= avui) s'envien a l'instant; la resta
// es desen a "Programats" per al trigger diari.
function accioProgramarEnviaments_(payload, ss) {
  const hoja = ss.getSheetByName(SHEETS.ENVIAMENT);
  const hojaPlantilles = ss.getSheetByName(SHEETS.PLANTILLES);
  const hojaRegistro = prepararHojaRegistro_(ss);
  const hojaProgramats = prepararHojaProgramats_(ss);

  assegurarColumnes_(hoja, 17);
  const fila = hoja.getRange(payload.alumneRow, 1, 1, 17).getValues()[0];
  const dades = construirInfoAlumne_(fila);
  const plantilles = cargarPlantilles_(hojaPlantilles);

  const ara = new Date();
  const enviatsAra = [];
  const programats = [];
  const errors = [];

  (payload.items || []).forEach(function (item) {
    const plantillaNom = item.plantillaNom;
    if (!plantillaNom) return;
    const dataStr = item.data;
    const dataObj = dataStr ? new Date(dataStr + 'T00:00:00') : null;

    if (dataObj && dataObj > ara) {
      afegirProgramat_(hojaProgramats, [payload.alumneRow, dades.nomAlumne, plantillaNom, dataObj, payload.adjunts || '', 'Pendent', new Date()]);
      programats.push({ plantillaNom: plantillaNom, data: dataStr });
      return;
    }

    try {
      const resultat = enviarPlantillaPerAlumne_(hoja, hojaPlantilles, hojaRegistro, plantilles, payload.alumneRow, dades, plantillaNom, payload.adjunts || '');
      if (resultat.errors.length === 0) {
        enviatsAra.push(plantillaNom);
      } else {
        resultat.errors.forEach(function (er) { errors.push({ plantillaNom: plantillaNom, error: er.error }); });
      }
    } catch (err) {
      errors.push({ plantillaNom: plantillaNom, error: err.message });
    }
  });

  return { enviatsAra: enviatsAra, programats: programats, errors: errors };
}

function notificarProblemes_(llista) {
  const destinatari = PropertiesService.getScriptProperties().getProperty('TEACHER_NOTIFY_EMAIL') ||
    Session.getEffectiveUser().getEmail();
  if (!destinatari) return;
  try {
    GmailApp.sendEmail(
      destinatari,
      "Gestor EE: incidències en l'enviament de correus",
      "S'han detectat les següents incidències:\n\n" + llista.join('\n')
    );
  } catch (err) {
    Logger.log("No s'ha pogut enviar el resum d'incidències: " + err.message);
  }
}

// ==== NUCLI D'ENVIAMENT COMPARTIT (trigger + enviament manual des de la web) ====

function resoldreDestinataris_(dades, tipusDestinatari) {
  const destinataris = [];
  switch (tipusDestinatari) {
    case 'alumnat':
      if (dades.correuAlumne) destinataris.push(dades.correuAlumne);
      break;
    case 'ambdós':
      if (dades.correuAlumne) destinataris.push(dades.correuAlumne);
      if (dades.correuTutor) destinataris.push(dades.correuTutor);
      break;
    case 'tutor/a':
    default:
      if (dades.correuTutor) destinataris.push(dades.correuTutor);
      break;
  }
  return destinataris;
}

function enviarCorreuCore_(params) {
  const dades = params.dades;
  const plantillaObj = params.plantillaObj;
  const destinataris = resoldreDestinataris_(dades, plantillaObj.destinatari);

  const enviats = [];
  const errors = [];
  const avisos = [];

  if (destinataris.length === 0) {
    errors.push({ destinatari: null, error: 'Sense destinataris vàlids (falta correu)' });
    return { enviats: enviats, errors: errors, avisos: avisos };
  }

  const adjunts = [];
  if (params.adjuntsStr) {
    String(params.adjuntsStr).split(',').forEach(function (ref) {
      const trimmed = ref.trim();
      if (!trimmed) return;
      try {
        const id = extraerIdDeDrive_(trimmed);
        if (!id) throw new Error('ID de Drive no reconegut');
        adjunts.push(DriveApp.getFileById(id).getBlob());
      } catch (err) {
        avisos.push('Adjunt ignorat (' + trimmed + '): ' + err.message);
      }
    });
  }

  destinataris.forEach(function (destinatari) {
    const opcions = { to: destinatari, subject: params.assumpte, htmlBody: params.cos };
    if (adjunts.length) opcions.attachments = adjunts;
    try {
      GmailApp.sendEmail(opcions.to, opcions.subject, '', opcions);
      registrarEnvio_(params.hojaRegistro, destinatari, params.assumpte, params.plantillaNom, 'OK');
      enviats.push(destinatari);
    } catch (err) {
      registrarEnvio_(params.hojaRegistro, destinatari, params.assumpte, params.plantillaNom, 'ERROR: ' + err.message);
      errors.push({ destinatari: destinatari, error: err.message });
    }
  });

  return { enviats: enviats, errors: errors, avisos: avisos };
}

function prepararHojaRegistro_(ss) {
  let hoja = ss.getSheetByName(SHEETS.REGISTRE);
  if (!hoja) {
    hoja = ss.insertSheet(SHEETS.REGISTRE);
    hoja.appendRow(['Data', 'Hora', 'Destinatari', 'Assumpte', 'Missatge enviat', 'Estat']);
  } else {
    const capçalera = hoja.getRange(1, 1, 1, Math.max(6, hoja.getLastColumn())).getValues()[0];
    if (!capçalera[5]) hoja.getRange(1, 6).setValue('Estat');
  }
  return hoja;
}

// Candicat curt (només mentre dura l'escriptura, mai durant l'enviament de
// Gmail) perquè dos enviaments simultanis (p.ex. el trigger diari i un clic
// manual) no escriguin la mateixa fila de "Registre" alhora — vegeu el
// comentari a doPost sobre ACCIONS_LOCK_CURT.
function registrarEnvio_(hoja, destinatari, assumpte, plantillaUsada, estat) {
  const fecha = new Date();
  const dataStr = Utilities.formatDate(fecha, Session.getScriptTimeZone(), 'dd/MM/yyyy');
  const horaStr = Utilities.formatDate(fecha, Session.getScriptTimeZone(), 'HH:mm');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    hoja.appendRow([dataStr, horaStr, destinatari, assumpte, plantillaUsada, estat]);
  } finally {
    lock.releaseLock();
  }
}

// Marca un bloc clàssic ("Enviament" E-H/I-L/M-P) com a enviat: casella a
// fals + data d'avui, amb un candicat curt igual que registrarEnvio_.
// Compartida per processarEnviaments_, enviarPlantillaPerAlumne_ i
// accioEnviarCorreu_ perquè les 3 marquin exactament igual.
function marcarEnviatBloc_(hoja, fila, bloc) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    hoja.getRange(fila, bloc.casella + 1).setValue(false);
    hoja.getRange(fila, bloc.data + 1).setValue(new Date());
  } finally {
    lock.releaseLock();
  }
}

function cargarPlantilles_(hoja) {
  if (!hoja) return {};
  const last = hoja.getLastRow();
  if (last < 5) return {};
  const dades = hoja.getRange(5, 1, last - 4, 3).getValues();
  const mapa = {};
  dades.forEach(function (fila) {
    const nom = fila[0], cos = fila[1], destinatari = fila[2];
    if (nom && cos) {
      mapa[String(nom).trim().toLowerCase()] = {
        nom: String(nom).trim(),
        cos: cos,
        destinatari: destinatari ? String(destinatari).trim().toLowerCase() : 'tutor/a'
      };
    }
  });
  return mapa;
}

function obtenirAssumpteBase_(hojaPlantilles) {
  return hojaPlantilles.getRange('B1').getValue() || 'Missatge IEB';
}

function substituirPlaceholders_(text, dades) {
  return String(text || '')
    .replace(/{{\s*nombreAlumno\s*}}/gi, dades.nomAlumne || '')
    .replace(/{{\s*correoAlumno\s*}}/gi, dades.correuAlumne || '')
    .replace(/{{\s*nombreTutor\s*}}/gi, dades.nomTutor || '')
    .replace(/{{\s*correoTutor\s*}}/gi, dades.correuTutor || '')
    .replace(/{{\s*anyAcademic\s*}}/gi, anyAcademicActual());
}

function anyAcademicActual() {
  const ara = new Date();
  const any = ara.getFullYear();
  const mes = ara.getMonth() + 1;
  const inici = mes >= 9 ? any : any - 1;
  return String(inici).slice(-2) + '-' + String(inici + 1).slice(-2);
}

function extraerIdDeDrive_(url) {
  const match = String(url).match(/[-\w]{25,}/);
  return match ? match[0] : null;
}

// ==== CONFIGURACIÓ / MIGRACIÓ del full "Enviar correus" (dropdown, any acadèmic) ====

function configurarFullEnviament() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const resum = configurarFullEnviament_(ss);
  // getUi() només funciona si es crida des del menú del propi full; si s'executa
  // manualment des de l'editor d'Apps Script (com en la primera configuració),
  // no hi ha UI disponible i llançaria un error — el resum ja queda igualment
  // registrat, així que només mostrem l'alerta quan és possible.
  try {
    SpreadsheetApp.getUi().alert('Configuració completada', resum.join('\n'), SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (err) {
    Logger.log('Configuració completada:\n' + resum.join('\n'));
  }
}

// Crea el full si no existeix (permet configurar una spreadsheet totalment en blanc).
function obtenirOCrearFull_(ss, nom) {
  let hoja = ss.getSheetByName(nom);
  if (!hoja) hoja = ss.insertSheet(nom);
  return hoja;
}

// Capçaleres base A:P d'"Enviament" (només s'escriuen les cel·les que estiguin buides).
// La Q (17) és opcional: si s'omple, es combina amb la A per mostrar/enviar "Nom Cognoms".
const CAPÇALERES_BASE_ENVIAMENT = [
  [1, 'Nom alumne/a'], [2, 'Correu alumnat'], [3, "Nom tutor/a d'empresa"], [4, 'Correu tutor/a'],
  [5, '✅'], [6, 'Plantilla'], [7, 'Adjunt (opcional)'], [8, 'Data Contacte inicial'],
  [9, '✅'], [10, 'Plantilla'], [11, 'Adjunt (opcional)'], [12, 'Data Seguiment'],
  [13, '✅'], [14, 'Plantilla'], [15, 'Adjunt (opcional)'], [16, 'Data Valoració Final'],
  [17, 'Cognoms (opcional)']
];

// Plantilles d'exemple perquè l'eina funcioni "out of the box" en un full nou.
const PLANTILLES_EXEMPLE = [
  ['contacteinicial',
    "<p>Bon dia, {{nombreTutor}},</p><p>Sóc el tutor/a de {{nombreAlumno}} i em poso en contacte per iniciar el seguiment de les pràctiques.</p><p>Salutacions cordials.</p>",
    'Tutor/a'],
  ['seguiment',
    "<p>Bon dia, {{nombreTutor}},</p><p>Com va {{nombreAlumno}} durant aquest període de pràctiques? Si tens algun comentari que ens pugui ajudar, ens agradaria conèixer-lo.</p><p>Salutacions cordials.</p>",
    'Tutor/a'],
  ['valoració final',
    "<p>Bon dia, {{nombreTutor}},</p><p>Estem arribant al final de les pràctiques de {{nombreAlumno}} i ens agradaria rebre la teva valoració del procés.</p><p>Salutacions cordials.</p>",
    'Tutor/a']
];

function configurarFullEnviament_(ss) {
  const canvis = [];

  const hoja = obtenirOCrearFull_(ss, SHEETS.ENVIAMENT);
  assegurarColumnes_(hoja, 17);

  CAPÇALERES_BASE_ENVIAMENT.forEach(function (parell) {
    const cel = hoja.getRange(1, parell[0]);
    if (!cel.getValue()) {
      cel.setValue(parell[1]);
      canvis.push('Capçalera base "' + parell[1] + '" afegida.');
    }
  });

  const hojaPlantilles = obtenirOCrearFull_(ss, SHEETS.PLANTILLES);
  const assumpteCel = hojaPlantilles.getRange('B1');
  if (!assumpteCel.getValue()) {
    assumpteCel.setValue('EE IEB {{nombreAlumno}} {{anyAcademic}}');
    canvis.push('Assumpte per defecte creat a Plantilles!B1.');
  }
  [[1, 'Nom plantilla'], [2, 'Cos del correu'], [3, 'Destinatari']].forEach(function (parell) {
    const cel = hojaPlantilles.getRange(4, parell[0]);
    if (!cel.getValue()) cel.setValue(parell[1]);
  });
  if (hojaPlantilles.getLastRow() < 5) {
    hojaPlantilles.getRange(5, 1, PLANTILLES_EXEMPLE.length, 3).setValues(PLANTILLES_EXEMPLE);
    canvis.push(PLANTILLES_EXEMPLE.length + ' plantilles d\'exemple afegides (edita-les al teu gust).');
  }
  const validacioDestinatari = SpreadsheetApp.newDataValidation()
    .requireValueInList(['Tutor/a', 'Alumnat', 'Ambdós'], true).setAllowInvalid(true).build();
  hojaPlantilles.getRange(5, 3, Math.max(1, hojaPlantilles.getLastRow() - 4), 1).setDataValidation(validacioDestinatari);

  const last = hoja.getLastRow();
  if (last > 1) {
    hoja.getRange(2, 5, last - 1, 1).insertCheckboxes();
    hoja.getRange(2, 9, last - 1, 1).insertCheckboxes();
    hoja.getRange(2, 13, last - 1, 1).insertCheckboxes();
    canvis.push('Caselles dels 3 blocs (E, I, M) activades per a ' + (last - 1) + ' files.');
  }

  const canviValidacio = refrescarValidacioPlantilles_(ss);
  if (canviValidacio) canvis.push(canviValidacio);

  const canviAny = migrarAnyAcademic_(hojaPlantilles);
  if (canviAny) canvis.push(canviAny);

  prepararHojaRegistro_(ss);
  canvis.push('Full "Registre" comprovat/actualitzat (columna Estat).');

  return canvis;
}

function refrescarValidacioPlantilles_(ss) {
  const hoja = ss.getSheetByName(SHEETS.ENVIAMENT);
  const hojaPlantilles = ss.getSheetByName(SHEETS.PLANTILLES);
  const last = hojaPlantilles.getLastRow();
  if (last < 5) return null;
  const rangNoms = hojaPlantilles.getRange(5, 1, last - 4, 1);
  const validacio = SpreadsheetApp.newDataValidation().requireValueInRange(rangNoms, true).setAllowInvalid(true).build();
  const lastEnviament = hoja.getLastRow();
  if (lastEnviament > 1) {
    [6, 10, 14].forEach(function (col) {
      hoja.getRange(2, col, lastEnviament - 1, 1).setDataValidation(validacio);
    });
  }
  return 'Llista desplegable de plantilles (F/J/N) reconstruïda.';
}

function migrarAnyAcademic_(hojaPlantilles) {
  const cel = hojaPlantilles.getRange('B1');
  const valor = String(cel.getValue() || '');
  if (valor.indexOf('{{anyAcademic}}') !== -1) return null;
  const match = valor.match(/\d{2}-\d{2}/);
  if (!match) return null;
  cel.setValue(valor.replace(match[0], '{{anyAcademic}}'));
  return "Assumpte migrat a l'any acadèmic dinàmic ({{anyAcademic}}).";
}

// ==== FULL "EXCEL OFICIAL" (roster real de seguiment de l'alumnat) ====
//
// Sempre és la PRIMERA pestanya del spreadsheet, sigui quin sigui el seu nom
// (canvia cada curs, p.ex. "2n EAS A 24-25"). Capçaleres a la fila 2, dades
// a partir de la fila 3. Alguns alumnes ocupen diverses files consecutives
// (un conveni/acord per fila): la primera fila del grup porta el nom i el
// mail; les següents (nom en blanc) són convenis addicionals del mateix
// alumne — per al dashboard es fa servir sempre la ÚLTIMA fila del grup.

const ROSTER_COLUMNS = [
  { header: "Nom i cognoms de l'alumne/a", tipus: 'text' },
  { header: "Mail de l'alumne/a", tipus: 'text' },
  { header: 'Ha començat pràctiques', tipus: 'select', opcions: ['SI', 'NO'] },
  { header: 'Fa dual?', tipus: 'select', opcions: ['SI', 'NO'] },
  { header: 'Delictes sexuals', tipus: 'select', opcions: ['SI', 'NO', 'NO CAL'] },
  { header: 'NIF empresa', tipus: 'text' },
  { header: "Nom de l'empresa", tipus: 'text' },
  { header: 'R02', tipus: 'select', opcions: ['SI', 'NO'] },
  { header: 'R03', tipus: 'select', opcions: ['SI', 'NO'] },
  { header: 'Número acord', tipus: 'text' },
  { header: 'Data inici', tipus: 'data' },
  { header: 'Data final', tipus: 'data' },
  { header: 'Acord (ref05) i pla activitats (ref06)', tipus: 'select', opcions: ['Entrega sol·licitud dades', 'He enviat el circuit', 'Signat per tothom'] },
  { header: 'Renúncia', tipus: 'select', opcions: ['FCT', 'Signat', 'Enviat a coordinació FCT'] },
  { header: 'Exempció (%)', tipus: 'select', opcions: ['No aplica', 'Sol.licitud enviada', '25%', '50%', '100%', 'Negativa'] },
  { header: "Contactes amb l'empresa", tipus: 'select', opcions: ['No he fet', 'Inicial', 'Seguiment', 'Valoració'] },
  { header: 'Seguiment alumne/a', tipus: 'select', opcions: ['Inici', 'Seguiment', 'Final'] },
  { header: 'Agenda SBID (1r T)', tipus: 'select', opcions: ['No fet', 'En procés', 'Fet'] },
  { header: 'Agenda SBID (2n T)', tipus: 'select', opcions: ['No fet', 'En procés', 'Fet'] },
  { header: 'Agenda SBID (3r T)', tipus: 'select', opcions: ['No fet', 'En procés', 'Fet'] },
  { header: 'R22 (Quadern FCT)', tipus: 'select', opcions: ['No esta fet', 'Falta signar alumne/a i tutors/es', 'Enviat a coordinació FCT', 'Rebut definitiu', 'Enviat definitiu'] },
  { header: 'Nota final', tipus: 'select', opcions: ['MOLT BONA', 'BONA', 'SUFICIENT', 'NO APTE'] },
  { header: 'Nota numèrica', tipus: 'text' },
  { header: 'Notes posades esfera', tipus: 'select', opcions: ['SI'] },
  { header: 'Erasmus+', tipus: 'select', opcions: ['SI'] },
  { header: 'Excel inserció laboral', tipus: 'select', opcions: ['Fet'] },
  { header: 'Enquesta inserció laboral', tipus: 'select', opcions: ['Fet'] },
  { header: 'Observacions', tipus: 'text' },
  { header: 'Hores realitzades', tipus: 'text' },
  { header: 'Mòbil tutor/a empresa', tipus: 'text' }
];
// Índexs 0-based per llegibilitat al codi de sota. Columna AC (índex 28) es
// fa servir per a les hores realitzades de cada conveni (abans "Mail
// tutor/a empresa", reaprofitada).
const ROSTER_IDX = { NOM: 0, MAIL: 1, PRACTIQUES: 2, ACORD: 12, EXEMPCIO: 14, QUADERN: 20, NOTA_FINAL: 21, HORES: 28 };

// Hores totals de quadern que ha de fer un alumne sense cap exempció.
const HORES_QUADERN_TOTAL = 515;

// Fases de la barra "Acord (ref05) i pla activitats (ref06)" (columna ACORD),
// en l'ordre en què avança el tràmit. Una cel·la buida es tracta com a fase 0.
const FASES_ACORD = ['(Pendent)', 'Entrega sol·licitud dades', 'He enviat el circuit', 'Signat per tothom'];

function obtenirFullRoster_(ss) {
  const fulls = ss.getSheets();
  if (!fulls.length) { const e = new Error('El full oficial no té cap pestanya'); e.code = 'NOT_FOUND'; throw e; }
  return fulls[0];
}

// Prepara un Google Sheets COMPLETAMENT NOU i buit perquè es pugui fer servir
// com a "Excel oficial": hi escriu les capçaleres de ROSTER_COLUMNS a la fila
// 2 i, quan és possible, els desplegables natius de Sheets per a les
// columnes de tipus 'select' (només per comoditat si algú obre el full
// directament — la web sempre fa servir el seu propi <select>, no en depèn).
// És idempotent i no toca res si el full ja té capçaleres: pensada perquè mai
// interfereixi amb un full real ja en ús.
function configurarFullOficial_(ss) {
  const hoja = obtenirFullRoster_(ss);
  const numCols = ROSTER_COLUMNS.length;
  const canvis = [];

  assegurarColumnes_(hoja, numCols);

  const capçaleraActual = hoja.getLastRow() >= 2 ? hoja.getRange(2, 1, 1, numCols).getValues()[0] : [];
  const jaTeCapçaleres = capçaleraActual.some(function (v) { return v !== '' && v !== null; });

  if (jaTeCapçaleres) {
    canvis.push('Aquest full ja tenia capçaleres a la fila 2: no s\'ha tocat res.');
    return canvis;
  }

  hoja.getRange(2, 1, 1, numCols).setValues([ROSTER_COLUMNS.map(function (c) { return c.header; })]);
  hoja.getRange(2, 1, 1, numCols).setFontWeight('bold');
  canvis.push('Capçaleres escrites a la fila 2 (' + numCols + ' columnes).');

  if (hoja.getLastRow() < 3) {
    hoja.insertRowAfter(2);
    canvis.push('Afegida una primera fila buida (fila 3) per començar a introduir alumnat.');
  }

  const FILES_VALIDACIO = 200;
  let desplegablesOk = 0;
  ROSTER_COLUMNS.forEach(function (col, idx) {
    if (col.tipus !== 'select' || !col.opcions) return;
    try {
      const rang = hoja.getRange(3, idx + 1, FILES_VALIDACIO, 1);
      const regla = SpreadsheetApp.newDataValidation().requireValueInList(col.opcions, true).setAllowInvalid(true).build();
      rang.setDataValidation(regla);
      desplegablesOk++;
    } catch (err) {
      canvis.push('No s\'ha pogut posar el desplegable natiu de "' + col.header + '": ' + err.message);
    }
  });
  if (desplegablesOk) canvis.push('Desplegables natius de Sheets aplicats a ' + desplegablesOk + ' columnes (files 3-' + (2 + FILES_VALIDACIO) + ').');

  return canvis;
}

// Si la columna té una Validació de dades de tipus "llista" configurada
// directament al Google Sheets (Dades > Validació de dades), es fan servir
// EIXES opcions en lloc de les fixades a ROSTER_COLUMNS — així, si algú
// canvia el desplegable directament al full (afegir/treure/renombrar
// opcions), la graella de la web ho reflecteix sense haver de tocar
// Code.gs ni tornar a desplegar. Si la columna no té cap validació pròpia
// (o no es pot llegir per qualsevol motiu), es manté el comportament antic:
// les opcions fixades al codi.
// Donada una regla de Validació de dades (o null si la cel·la no en té),
// n'extreu la llista d'opcions com a text. No fa cap crida a l'API: la regla
// ja s'ha llegit abans en bloc amb getDataValidations() (vegeu
// obtenirDadesRoster_) per evitar una crida separada per columna.
function extreureOpcionsValidacio_(regla) {
  if (!regla) return null;
  try {
    const criteri = regla.getCriteriaType();
    const valors = regla.getCriteriaValues();
    if (criteri === SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST) {
      const llista = valors[0];
      return (llista && llista.length) ? llista : null;
    }
    if (criteri === SpreadsheetApp.DataValidationCriteria.VALUE_IN_RANGE) {
      const plans = valors[0].getValues().reduce(function (acc, fila) { return acc.concat(fila); }, []);
      const unics = plans.filter(function (v, i) { return v !== '' && v !== null && plans.indexOf(v) === i; });
      return unics.length ? unics : null;
    }
    return null;
  } catch (err) {
    return null;
  }
}

// Retorna, per a cada columna de ROSTER_COLUMNS, el seu tipus i (si és
// 'select') les opcions reals — les de la Validació de dades del Sheet si
// n'hi ha (llegides amb una sola crida getDataValidations() sobre la fila
// mostra, en lloc d'una crida getDataValidation() per columna), o si no les
// fixades al codi. Es fa servir tant per a la graella d'"Excel oficial" com
// per a la pestanya "Tot" del panell ràpid del Dashboard.
function obtenirTipusColumnesRoster_(hoja) {
  const last = hoja.getLastRow();
  const numCols = ROSTER_COLUMNS.length;
  const validacionsFilaMostra = last >= 3
    ? hoja.getRange(3, 1, 1, numCols).getDataValidations()[0]
    : null;

  return ROSTER_COLUMNS.map(function (c, idx) {
    if (c.tipus !== 'select') return { tipus: c.tipus, opcions: null };
    const opcionsSheet = validacionsFilaMostra ? extreureOpcionsValidacio_(validacionsFilaMostra[idx]) : null;
    return { tipus: 'select', opcions: opcionsSheet || c.opcions || null };
  });
}

function obtenirDadesRoster_(ss) {
  const hoja = obtenirFullRoster_(ss);
  const last = hoja.getLastRow();
  const numCols = ROSTER_COLUMNS.length;

  // La capçalera (fila 2) i totes les dades (fila 3 en avant) es llegeixen
  // amb una sola crida getValues() sobre tot el rang, en lloc d'una crida
  // per la capçalera i una altra per les dades.
  let headers = ROSTER_COLUMNS.map(function (c) { return c.header; });
  let rows = [];
  if (last >= 2) {
    const totes = hoja.getRange(2, 1, last - 1, numCols).getValues();
    headers = totes[0];
    rows = totes.slice(1).map(function (fila, i) {
      return { row: i + 3, values: fila };
    });
  }

  const columnTypes = obtenirTipusColumnesRoster_(hoja);

  return { headers: headers, rows: rows, columnTypes: columnTypes };
}

function actualitzarCellaRoster_(ss, payload) {
  const hoja = obtenirFullRoster_(ss);
  const definicio = ROSTER_COLUMNS[payload.col - 1];
  let valor = payload.value;
  if (definicio && definicio.tipus === 'data') valor = valor ? new Date(valor) : '';
  hoja.getRange(payload.row, payload.col).setValue(valor);
  return { row: payload.row, col: payload.col, value: valor };
}

// Escriu diverses cel·les 1-based d'una mateixa fila (cells: {col: valor})
// agrupant les columnes contigües en una sola crida getRange().setValues()
// per grup, en lloc d'una crida setValue() per columna — mateix resultat,
// menys crides a l'API de Sheets. Aplica el mateix tractament de dates que
// actualitzarCellaRoster_ segons ROSTER_COLUMNS. Es fa servir tant des
// d'actualitzarCellesRoster_ (acció "updateCells") com des de
// crearConveniRoster_.
function escriureCellesRoster_(hoja, fila, cells) {
  const columnes = Object.keys(cells).map(Number).sort(function (a, b) { return a - b; });
  let i = 0;
  while (i < columnes.length) {
    let j = i;
    while (j + 1 < columnes.length && columnes[j + 1] === columnes[j] + 1) j++;
    const colInici = columnes[i];
    const valors = [];
    for (let col = colInici; col <= columnes[j]; col++) {
      const definicio = ROSTER_COLUMNS[col - 1];
      let valor = cells[col];
      if (definicio && definicio.tipus === 'data') valor = valor ? new Date(valor) : '';
      valors.push(valor);
    }
    hoja.getRange(fila, colInici, 1, valors.length).setValues([valors]);
    i = j + 1;
  }
}

// Igual que actualitzarCellaRoster_ però per a diverses cel·les de cop
// (payload.cells: { col1Based: valor }), i torna el dashboard recalculat en
// la mateixa resposta — pensada pel panell ràpid del Dashboard, que abans
// feia 4 updateCell seguits més un getDashboard per refrescar-se.
function actualitzarCellesRoster_(ss, payload) {
  const hoja = obtenirFullRoster_(ss);
  escriureCellesRoster_(hoja, payload.row, payload.cells || {});
  return obtenirDashboardRoster_(ss);
}

// Insereix una fila buida just després de `afterRow` (Sheets copia el format i
// les validacions de la fila anterior automàticament). Serveis per afegir un
// nou conveni/acord consecutiu per a un alumne (deixant el nom en blanc, com
// la resta de convenis addicionals del mateix grup).
function inserirFilaRoster_(ss, payload) {
  const hoja = obtenirFullRoster_(ss);
  const afterRow = Number(payload.afterRow);
  if (!afterRow || afterRow < 2) { const e = new Error('Fila no vàlida'); e.code = 'BAD_REQUEST'; throw e; }
  hoja.insertRowAfter(afterRow);
  return { insertedRow: afterRow + 1 };
}

// Igual que inserirFilaRoster_ però, en una sola crida, també escriu els
// valors inicials del conveni nou (payload.camps: { col1Based: valor }) i
// torna el dashboard recalculat — es fa servir des del panell ràpid del
// Dashboard ("Crear conveni") per no haver de fer cap crida addicional
// (ni per camp ni per refrescar-se després).
// Els camps buits del formulari NO s'escriuen (es deixen tal com queda la
// fila nova, en blanc): p.ex. si "R02"/"R03" tenen casella de verificació
// natiu al Sheet real, escriure-hi una cadena buida les marcaria com a
// "fals" (una casella visible) en lloc de deixar-les sense tocar.
function crearConveniRoster_(ss, payload) {
  const hoja = obtenirFullRoster_(ss);
  const afterRow = Number(payload.afterRow);
  if (!afterRow || afterRow < 2) { const e = new Error('Fila no vàlida'); e.code = 'BAD_REQUEST'; throw e; }
  hoja.insertRowAfter(afterRow);
  const novaFila = afterRow + 1;
  const camps = payload.camps || {};
  const campsNoBuits = {};
  Object.keys(camps).forEach(function (colStr) {
    const valor = camps[colStr];
    if (valor !== '' && valor !== null && valor !== undefined) campsNoBuits[colStr] = valor;
  });
  escriureCellesRoster_(hoja, novaFila, campsNoBuits);
  return obtenirDashboardRoster_(ss);
}

// Retorna tots els valors d'UNA fila concreta de "Excel oficial", en l'ordre
// de ROSTER_COLUMNS, junt amb el tipus/opcions de cada columna (igual que
// getSheetData) — es fa servir des de la pestanya "Tot" del panell ràpid
// del Dashboard per veure I EDITAR un conveni concret sense haver d'anar a
// la graella sencera. Els valors es tornen tal qual els dona getValues()
// (les dates com a Date, no com a text ja formatat), perquè la web els
// pugui precarregar directament als mateixos controls (select/date/text)
// que ja fa servir "Excel oficial".
function obtenirConveniComplet_(ss, payload) {
  const hoja = obtenirFullRoster_(ss);
  const row = Number(payload.row);
  if (!row || row < 3 || row > hoja.getLastRow()) { const e = new Error('Fila no vàlida'); e.code = 'BAD_REQUEST'; throw e; }
  const valors = hoja.getRange(row, 1, 1, ROSTER_COLUMNS.length).getValues()[0];
  const columnTypes = obtenirTipusColumnesRoster_(hoja);
  const camps = ROSTER_COLUMNS.map(function (col, idx) {
    return { header: col.header, valor: valors[idx], tipus: columnTypes[idx].tipus, opcions: columnTypes[idx].opcions };
  });
  return { row: row, camps: camps };
}

// Elimina sencera una fila (conveni) de "Excel oficial" i torna el dashboard
// recalculat — es fa servir des de la pestanya "Tot" del panell ràpid del
// Dashboard. Si era l'única fila de l'alumne, deixa de sortir al Dashboard.
function eliminarConveniRoster_(ss, payload) {
  const hoja = obtenirFullRoster_(ss);
  const row = Number(payload.row);
  if (!row || row < 3 || row > hoja.getLastRow()) { const e = new Error('Fila no vàlida'); e.code = 'BAD_REQUEST'; throw e; }
  hoja.deleteRow(row);
  return obtenirDashboardRoster_(ss);
}

// Agrupa totes les files d'un mateix alumne (diversos convenis) en un sol grup,
// tant si les files addicionals deixen el nom en blanc (continuació) com si hi
// repeteixen el nom (p.ex. en afegir manualment una fila nova). El grup sempre
// fa servir la fila més avall (l'última introduïda) com a "estat" actual, de
// manera que només el conveni més recent compta com a actiu/finalitzat.
function parseHores_(valor) {
  if (valor === '' || valor === null || valor === undefined) return 0;
  const net = String(valor).replace(',', '.').replace(/[^0-9.\-]/g, '');
  const n = parseFloat(net);
  return isNaN(n) ? 0 : n;
}

function agruparAlumnesRoster_(files, primeraFilaNum) {
  const grups = [];
  const indexPerNom = {};
  let grupActual = null;

  function afegirFilaAlGrup_(g, row, filaNum) {
    g.ultimaFila = filaNum;
    g.estat = row;
    g.files.push(filaNum);
    g.totalHores += parseHores_(row[ROSTER_IDX.HORES]);
    if (teExempcio_(row[ROSTER_IDX.EXEMPCIO])) g.exempcio = row[ROSTER_IDX.EXEMPCIO];
  }

  files.forEach(function (row, i) {
    const filaNum = primeraFilaNum + i;
    const teContingut = row.some(function (v) { return v !== '' && v !== null; });
    const nomFila = row[ROSTER_IDX.NOM] ? String(row[ROSTER_IDX.NOM]).trim() : '';

    if (nomFila) {
      const clau = nomFila.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(indexPerNom, clau)) {
        grupActual = grups[indexPerNom[clau]];
        afegirFilaAlGrup_(grupActual, row, filaNum);
      } else {
        grupActual = {
          primeraFila: filaNum, ultimaFila: filaNum, nom: row[ROSTER_IDX.NOM], mail: row[ROSTER_IDX.MAIL],
          estat: row, files: [filaNum], totalHores: parseHores_(row[ROSTER_IDX.HORES]), exempcio: row[ROSTER_IDX.EXEMPCIO]
        };
        indexPerNom[clau] = grups.length;
        grups.push(grupActual);
      }
    } else if (grupActual && teContingut) {
      afegirFilaAlGrup_(grupActual, row, filaNum);
    } else if (!teContingut) {
      grupActual = null;
    }
  });

  return grups;
}

// Exempció "en curs" (a comptar al dashboard): qualsevol valor real diferent
// de "No aplica" (sol·licitud enviada, un percentatge concedit o denegada).
function teExempcio_(valor) {
  return !!valor && valor !== 'No aplica';
}

// Només "25%"/"50%"/"100%" redueixen l'objectiu d'hores; "Sol.licitud enviada"
// i "Negativa" es tracten com a 0% (l'objectiu es manté a 515h) fins que
// quedi confirmat un percentatge concret. Admet tant text amb "%" (p. ex. la
// nostra pròpia graella) com un número cru: si la cel·la de l'Excel oficial
// té format de percentatge de Google Sheets, getValues() en retorna el valor
// subjacent (0.25) i no el text mostrat ("25%"), així que cal interpretar-lo
// igualment.
function parseExempcioPercent_(valor) {
  if (valor === '' || valor === null || valor === undefined) return 0;
  if (typeof valor === 'number') return valor <= 1 ? valor * 100 : valor;
  const text = String(valor).trim();
  const ambPercent = text.match(/(\d+(?:[.,]\d+)?)\s*%/);
  if (ambPercent) return Number(ambPercent[1].replace(',', '.'));
  const num = Number(text.replace(',', '.'));
  if (text !== '' && !isNaN(num)) return num <= 1 ? num * 100 : num;
  return 0;
}

// Fase de la barra "Acord (ref05) i pla activitats (ref06)" a partir del
// valor de la columna ACORD (buit = fase 0, "(Pendent)").
function calcularFaseAcord_(valor) {
  const idx = FASES_ACORD.indexOf(valor);
  return {
    etiqueta: idx === -1 ? (valor || FASES_ACORD[0]) : valor,
    index: idx === -1 ? 0 : idx,
    total: FASES_ACORD.length
  };
}

function obtenirDashboardRoster_(ss) {
  const hoja = obtenirFullRoster_(ss);
  const last = hoja.getLastRow();
  if (last < 3) {
    return { tiles: { actius: 0, finalitzats: 0, pendentsDocumentacio: 0, pendentsTancar: 0, total: 0 }, alumnes: [] };
  }

  const files = hoja.getRange(3, 1, last - 2, ROSTER_COLUMNS.length).getValues();
  const grups = agruparAlumnesRoster_(files, 3);

  let actius = 0, finalitzats = 0, pendentsDocumentacio = 0, pendentsTancar = 0;
  const alumnes = grups.map(function (g) {
    const row = g.estat;
    const practiques = row[ROSTER_IDX.PRACTIQUES];
    const notaFinal = row[ROSTER_IDX.NOTA_FINAL];
    const acord = row[ROSTER_IDX.ACORD];
    const quadern = row[ROSTER_IDX.QUADERN];
    const exempcio = g.exempcio;
    const teExempcioActiva = teExempcio_(exempcio);

    // L'exempció ja NO redueix l'objectiu de 515h: en lloc d'això, el seu
    // percentatge es compta com a hores ja fetes (25% de 515h = 128,75h "de
    // regal"), sumades a les hores reals introduïdes a "Hores realitzades".
    // Així, un alumne amb exempció es veu com si ja hagués avançat una part
    // del quadern, no com si li calguessin menys hores en total.
    const percentExempcio = parseExempcioPercent_(exempcio);
    const horesExempcio = HORES_QUADERN_TOTAL * (percentExempcio / 100);
    const horesObjectiu = HORES_QUADERN_TOTAL;
    const horesFetes = g.totalHores + horesExempcio;
    const horesPendents = Math.max(0, horesObjectiu - horesFetes);
    const fase = calcularFaseAcord_(acord);
    const dataIniciVal = row[10];
    const dataFinalVal = row[11];
    // Hores del conveni actual (última fila) tot sol, per pintar-les de
    // manera diferent a la barra del Dashboard mentre el conveni encara no
    // ha acabat (Data final buida o futura).
    const horesConveniActual = parseHores_(row[ROSTER_IDX.HORES]);
    const avui = new Date();
    avui.setHours(0, 0, 0, 0);
    // El conveni actual s'acaba l'endemà de la Data final (el mateix dia
    // encara compta com a pràctiques en curs).
    const conveniActualFinalitzat = dataFinalVal instanceof Date && dataFinalVal < avui;

    // Estats (només un és cert alhora):
    // - Finalitzat: té Nota final.
    // - Pendent de tancar: sense nota, el conveni actual ja ha acabat i té
    //   les 515h completes (comptant l'exempció). Falta posar la nota.
    // - Actiu: sense nota, "Ha començat pràctiques" = SI i el conveni actual
    //   no ha acabat. Si ha acabat però falten hores, deixa de ser actiu i
    //   torna a l'estat inicial (sense pràctiques) fins que tingui un conveni
    //   nou; la columna "Ha començat pràctiques" del Sheet no es toca.
    const finalitzat = !!notaFinal;
    const pendentTancar = !finalitzat && conveniActualFinalitzat && horesPendents === 0;
    const actiu = !finalitzat && !conveniActualFinalitzat && practiques === 'SI';
    const conveniAcabatAmbHoresPendents = !finalitzat && conveniActualFinalitzat && horesPendents > 0;
    // Pendent de documentació: només mira l'"Acord (ref05) i pla activitats
    // (ref06)" (columna M) — abans també exigia el "R22 (Quadern FCT)" en
    // "Enviat definitiu", però ja no.
    const faltaDocument = !finalitzat && acord !== 'Signat per tothom';

    if (finalitzat) finalitzats++;
    else if (pendentTancar) pendentsTancar++;
    else if (actiu) actius++;
    if (actiu && faltaDocument) pendentsDocumentacio++;

    return {
      primeraFila: g.primeraFila,
      ultimaFila: g.ultimaFila,
      filesConveni: g.files,
      nom: g.nom,
      mail: g.mail,
      empresa: row[6],
      practiques: practiques,
      acord: acord,
      quadern: quadern,
      notaFinal: notaFinal,
      exempcio: exempcio,
      observacions: row[27] || '',
      dataInici: dataIniciVal instanceof Date ? Utilities.formatDate(dataIniciVal, Session.getScriptTimeZone(), 'yyyy-MM-dd') : '',
      dataFinal: dataFinalVal instanceof Date ? Utilities.formatDate(dataFinalVal, Session.getScriptTimeZone(), 'yyyy-MM-dd') : '',
      teExempcio: teExempcioActiva,
      finalitzat: finalitzat,
      pendentTancar: pendentTancar,
      conveniAcabatAmbHoresPendents: conveniAcabatAmbHoresPendents,
      actiu: actiu,
      faltaDocument: faltaDocument,
      horesFetes: horesFetes,
      horesObjectiu: horesObjectiu,
      horesPendents: horesPendents,
      horesConveniActual: horesConveniActual,
      conveniActualFinalitzat: conveniActualFinalitzat,
      faseConveni: fase.etiqueta,
      faseConveniIndex: fase.index,
      faseConveniTotal: fase.total
    };
  });

  return {
    tiles: {
      actius: actius,
      finalitzats: finalitzats,
      pendentsDocumentacio: pendentsDocumentacio,
      pendentsTancar: pendentsTancar,
      total: grups.length
    },
    alumnes: alumnes
  };
}

// ==== API WEB (doGet / doPost) ====

function doGet() {
  return ContentService.createTextOutput('Gestor EE API — utilitza POST.').setMimeType(ContentService.MimeType.TEXT);
}

// ==== SEGURETAT DE L'API ====
//
// La web app és pública (ANYONE_ANONYMOUS) i s'executa amb els permisos del
// compte que la desplega (USER_DEPLOYING). Sense cap control, qualsevol que
// conegués la URL /exec podria llegir/escriure qualsevol Sheet al qual aquest
// compte tingui accés (també un Sheet creat per ell mateix i compartit amb
// aquest compte) i fer enviar correus des d'aquest compte. Per això:
//
// 1. APP_PASSWORD (obligatòria): totes les accions excepte "ping" han de
//    portar la contrasenya correcta. Si la propietat no existeix, l'API es
//    nega a fer res (millor parar que quedar oberta per descuit).
// 2. ALLOWED_SHEET_IDS (opcional, però recomanada): llista d'IDs de Sheets
//    separats per comes. Si està definida, qualsevol altre sheetId es rebutja,
//    encara que la contrasenya sigui correcta.
function comprovarAcces_(body) {
  const props = PropertiesService.getScriptProperties();
  const esperada = props.getProperty('APP_PASSWORD');
  if (!esperada) {
    const e = new Error("L'API no està configurada: falta la Script Property APP_PASSWORD (vegeu DEPLOY.md).");
    e.code = 'SERVER_NOT_CONFIGURED';
    throw e;
  }

  const rebuda = typeof body.password === 'string' ? body.password : '';
  if (!rebuda) {
    const e = new Error('Cal la contrasenya de la web.');
    e.code = 'AUTH_REQUIRED';
    throw e;
  }
  if (!contrasenyesIguals_(rebuda, esperada)) {
    // Una petita espera per fer més lent provar contrasenyes a cegues.
    Utilities.sleep(1500);
    const e = new Error('Contrasenya incorrecta.');
    e.code = 'WRONG_PASSWORD';
    throw e;
  }

  const sheetId = body.payload && body.payload.sheetId;
  const permesos = String(props.getProperty('ALLOWED_SHEET_IDS') || '')
    .split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  if (sheetId && permesos.length && permesos.indexOf(String(sheetId).trim()) === -1) {
    const e = new Error("Aquest Google Sheets no està autoritzat al servidor (afegeix-ne l'ID a ALLOWED_SHEET_IDS).");
    e.code = 'SHEET_NOT_ALLOWED';
    throw e;
  }
}

// Comparació que no s'atura al primer caràcter diferent, perquè el temps de
// resposta no doni pistes de quants caràcters coincideixen.
function contrasenyesIguals_(a, b) {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return jsonResponse_({ ok: false, error: { code: 'BAD_REQUEST', message: 'JSON invàlid' } });
  }

  const accio = body.action;
  const payload = body.payload || {};

  try {
    if (accio === 'ping') {
      return jsonResponse_({ ok: true, data: { time: new Date().toISOString(), version: '1.0' } });
    }

    comprovarAcces_(body);

    const ss = payload.sheetId ? SpreadsheetApp.openById(payload.sheetId) : null;

    // Les accions d'enviament (Gmail + adjunts de Drive) poden trigar molts
    // segons; NO es queden amb el candicat global durant tota la seva durada
    // (ACCIONS_LOCK_CURT), perquè cap altra edició del Dashboard/Excel
    // oficial n'hagi d'esperar la fi. En lloc d'això, cada escriptura
    // puntual al Sheet que fan (registrar, marcar casella/data, cua de
    // "Programats") agafa el seu propi candicat curt just abans d'escriure
    // (vegeu registrarEnvio_, marcarEnviatBloc_ i afegirProgramat_/
    // marcarResultatProgramat_).
    const necessitaLock = ACCIONS_MUTABLES.indexOf(accio) !== -1 && ACCIONS_LOCK_CURT.indexOf(accio) === -1;
    const lock = necessitaLock ? LockService.getScriptLock() : null;
    if (lock) lock.waitLock(10000);
    try {
      const resultat = executarAccio_(accio, payload, ss);
      return jsonResponse_({ ok: true, data: resultat });
    } finally {
      if (lock) lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse_({ ok: false, error: { code: err.code || 'SERVER_ERROR', message: err.message } });
  }
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function executarAccio_(accio, payload, ss) {
  if (!ss) { const e = new Error('Falta sheetId'); e.code = 'MISSING_SHEET'; throw e; }

  switch (accio) {
    case 'getDashboard': return obtenirDashboardRoster_(ss);
    case 'getSheetData': return obtenirDadesRoster_(ss);
    case 'configurarFullOficial': return { canvis: configurarFullOficial_(ss) };
    case 'updateCell': return actualitzarCellaRoster_(ss, payload);
    case 'updateCells': return actualitzarCellesRoster_(ss, payload);
    case 'insertRow': return inserirFilaRoster_(ss, payload);
    case 'crearConveni': return crearConveniRoster_(ss, payload);
    case 'getConveniComplet': return obtenirConveniComplet_(ss, payload);
    case 'deleteConveni': return eliminarConveniRoster_(ss, payload);
    case 'getPlantilles': return obtenirPlantillesApi_(ss);
    case 'updatePlantilla': return actualitzarPlantilla_(ss, payload);
    case 'getStudents': return obtenirAlumnes_(ss);
    case 'updateAlumneTutor': return actualitzarTutorAlumne_(ss, payload);
    case 'previewCorreu': return generarAssumpteICos_(ss, payload.alumneRow, payload.plantillaNom);
    case 'enviarCorreu': return accioEnviarCorreu_(payload, ss);
    case 'programarEnviaments': return accioProgramarEnviaments_(payload, ss);
    case 'getProgramats': return obtenirProgramats_(ss);
    case 'updateProgramat': return actualitzarProgramat_(ss, payload);
    case 'deleteProgramat': return eliminarProgramat_(ss, payload);
    case 'processarEnviamentsAra': return accioProcessarEnviamentsAra_(ss);
    case 'configurarFull': return { canvis: configurarFullEnviament_(ss) };
    case 'getRegistre': return obtenirRegistre_(ss, payload.limit);
    default: { const e = new Error('Acció desconeguda: ' + accio); e.code = 'UNKNOWN_ACTION'; throw e; }
  }
}

// ==== HANDLERS DE L'API — "Enviar correus" (full Enviament/Plantilles) ====

function obtenirPlantillesApi_(ss) {
  const hoja = ss.getSheetByName(SHEETS.PLANTILLES);
  if (!hoja) return { assumpteBase: 'Missatge IEB', plantilles: [] };
  const mapa = cargarPlantilles_(hoja);
  const llista = Object.keys(mapa).map(function (key) {
    return { nom: mapa[key].nom, cos: mapa[key].cos, destinatari: mapa[key].destinatari };
  });
  return { assumpteBase: obtenirAssumpteBase_(hoja), plantilles: llista };
}

// Desa canvis d'una plantilla existent (cos i/o destinatari) directament al full
// "Plantilles", perquè es puguin editar les plantilles des de la mateixa web.
function actualitzarPlantilla_(ss, payload) {
  const hoja = ss.getSheetByName(SHEETS.PLANTILLES);
  const last = hoja.getLastRow();
  if (last < 5) { const e = new Error('No hi ha plantilles'); e.code = 'NOT_FOUND'; throw e; }

  const noms = hoja.getRange(5, 1, last - 4, 1).getValues();
  const buscada = String(payload.plantillaNom || '').trim().toLowerCase();
  const idx = noms.findIndex(function (fila) { return String(fila[0]).trim().toLowerCase() === buscada; });
  if (idx === -1) { const e = new Error('Plantilla no trobada: ' + payload.plantillaNom); e.code = 'NOT_FOUND'; throw e; }

  const fila = 5 + idx;
  if (payload.cos !== undefined) hoja.getRange(fila, 2).setValue(payload.cos);
  if (payload.destinatari) {
    const valorMostrat = DESTINATARI_DISPLAY[String(payload.destinatari).trim().toLowerCase()] || payload.destinatari;
    hoja.getRange(fila, 3).setValue(valorMostrat);
  }
  return { ok: true };
}

// Permet editar el nom i el correu del tutor/a d'empresa (columnes C/D) d'un
// alumne des de la mateixa web, sense haver d'obrir el Sheet directament.
// C i D són contigües: si arriben els dos camps de cop (el cas normal des
// de la web), s'escriuen amb una sola crida setValues() en lloc de dues
// setValue() seguides; si només arriba un dels dos, es llegeix abans
// l'altre perquè no es perdi (mateix resultat que abans).
function actualitzarTutorAlumne_(ss, payload) {
  const hoja = ss.getSheetByName(SHEETS.ENVIAMENT);
  if (payload.nomTutor === undefined && payload.correuTutor === undefined) return { ok: true };

  let nomTutor = payload.nomTutor;
  let correuTutor = payload.correuTutor;
  if (nomTutor === undefined || correuTutor === undefined) {
    const actual = hoja.getRange(payload.alumneRow, 3, 1, 2).getValues()[0];
    if (nomTutor === undefined) nomTutor = actual[0];
    if (correuTutor === undefined) correuTutor = actual[1];
  }
  hoja.getRange(payload.alumneRow, 3, 1, 2).setValues([[nomTutor, correuTutor]]);
  return { ok: true };
}

function obtenirAlumnes_(ss) {
  const hoja = ss.getSheetByName(SHEETS.ENVIAMENT);
  if (!hoja) return { alumnes: [] };
  const last = hoja.getLastRow();
  if (last < 2) return { alumnes: [] };
  assegurarColumnes_(hoja, 17);
  const dades = hoja.getRange(2, 1, last - 1, 17).getValues();
  const alumnes = dades
    .map(function (fila, i) {
      const info = construirInfoAlumne_(fila);
      info.row = i + 2;
      return info;
    })
    .filter(function (a) { return a.nomAlumne; });
  return { alumnes: alumnes };
}

function generarAssumpteICos_(ss, alumneRow, plantillaNom) {
  const hojaEnviament = ss.getSheetByName(SHEETS.ENVIAMENT);
  const hojaPlantilles = ss.getSheetByName(SHEETS.PLANTILLES);
  assegurarColumnes_(hojaEnviament, 17);
  const fila = hojaEnviament.getRange(alumneRow, 1, 1, 17).getValues()[0];
  const dades = construirInfoAlumne_(fila);

  const plantilles = cargarPlantilles_(hojaPlantilles);
  const plantillaObj = plantilles[String(plantillaNom || '').trim().toLowerCase()];
  if (!plantillaObj) { const e = new Error('Plantilla no trobada: ' + plantillaNom); e.code = 'NOT_FOUND'; throw e; }

  return {
    assumpte: substituirPlaceholders_(obtenirAssumpteBase_(hojaPlantilles), dades),
    cos: substituirPlaceholders_(plantillaObj.cos, dades),
    destinatari: plantillaObj.destinatari,
    destinataris: resoldreDestinataris_(dades, plantillaObj.destinatari)
  };
}

function accioEnviarCorreu_(payload, ss) {
  const hoja = ss.getSheetByName(SHEETS.ENVIAMENT);
  const hojaPlantilles = ss.getSheetByName(SHEETS.PLANTILLES);
  const hojaRegistro = prepararHojaRegistro_(ss);

  assegurarColumnes_(hoja, 17);
  const fila = hoja.getRange(payload.alumneRow, 1, 1, 17).getValues()[0];
  const dades = construirInfoAlumne_(fila);

  const plantilles = cargarPlantilles_(hojaPlantilles);
  const plantillaObj = plantilles[String(payload.plantillaNom || '').trim().toLowerCase()];
  if (!plantillaObj) { const e = new Error('Plantilla no trobada: ' + payload.plantillaNom); e.code = 'NOT_FOUND'; throw e; }

  const assumpte = payload.assumpte || substituirPlaceholders_(obtenirAssumpteBase_(hojaPlantilles), dades);
  const cos = payload.cos || substituirPlaceholders_(plantillaObj.cos, dades);

  const resultat = enviarCorreuCore_({
    dades: dades,
    plantillaObj: plantillaObj,
    assumpte: assumpte,
    cos: cos,
    adjuntsStr: payload.adjunts || '',
    hojaRegistro: hojaRegistro,
    plantillaNom: String(payload.plantillaNom).trim()
  });

  if (resultat.errors.length === 0) {
    const blocIdx = detectarBlocPerPlantilla_(payload.plantillaNom);
    if (blocIdx !== -1) {
      marcarEnviatBloc_(hoja, payload.alumneRow, BLOCS[blocIdx]);
    }
  }

  return resultat;
}

function detectarBlocPerPlantilla_(nom) {
  const normalitzat = String(nom || '')
    .trim().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '');
  return ['contacteinicial', 'seguiment', 'valoraciofinal'].indexOf(normalitzat);
}

function obtenirRegistre_(ss, limit) {
  const hoja = ss.getSheetByName(SHEETS.REGISTRE);
  if (!hoja) return { files: [] };
  const last = hoja.getLastRow();
  if (last < 2) return { files: [] };
  const n = Math.min(limit || 20, last - 1);
  const inici = last - n + 1;
  const dades = hoja.getRange(inici, 1, n, 6).getValues();
  const files = dades.map(function (fila) {
    return { data: fila[0], hora: fila[1], destinatari: fila[2], assumpte: fila[3], plantilla: fila[4], estat: fila[5] };
  }).reverse();
  return { files: files };
}
