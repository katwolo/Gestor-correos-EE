const Correus = (function () {
  let alumnes = [];
  let plantilles = [];
  let cercaAlumne = '';
  let wizard = { step: 'alumne', alumneRow: null, items: [], adjunts: '', preview: [] };
  let vistaProgramats = false;
  let programats = [];
  let programatEditant = null;
  // Encàrrec que arriba del botó "Enviar recordatori" del Dashboard: s'aplica
  // just després que acabin de carregar alumnes i plantilles.
  let preseleccioPendent = null;

  const STEP_ORDER = ['alumne', 'tutor', 'plantilla', 'adjunts', 'confirmar'];
  const STEP_LABELS = { alumne: 'Alumne/a', tutor: 'Tutor/a', plantilla: 'Plantilles', adjunts: 'Adjunts', confirmar: 'Confirmar' };
  const STEP_ICONS = { alumne: '👤', tutor: '🏢', plantilla: '📄', adjunts: '📎', confirmar: '✅' };
  const DESTINATARI_LABELS = { 'tutor/a': 'Tutor/a', alumnat: 'Alumnat', 'ambdós': 'Ambdós' };

  function init() {
    document.getElementById('correus-sheet-link-save').addEventListener('click', onSaveLink);
    document.getElementById('correus-inici-btn').addEventListener('click', resetWizard);
    document.getElementById('correus-programats-btn').addEventListener('click', obrirProgramats);
    document.getElementById('correus-configurar-full-btn').addEventListener('click', onConfigurarFullNou);

    const input = document.getElementById('correus-sheet-link-input');
    const existing = State.getSheetIdCorreus();
    if (existing) input.value = 'https://docs.google.com/spreadsheets/d/' + existing;

    State.on('sheetIdCorreus', function () { refreshGate(); });
    refreshGate();
  }

  function onSaveLink() {
    const raw = document.getElementById('correus-sheet-link-input').value.trim();
    const id = Util.extractSheetId(raw);
    const status = document.getElementById('correus-sheet-link-status');
    if (!id) {
      status.textContent = 'No s\'ha reconegut cap ID de Google Sheets en aquest enllaç.';
      return;
    }
    State.setSheetIdCorreus(id);
    status.textContent = 'Enllaç desat.';
    refreshGate();
  }

  function refreshGate() {
    const has = !!State.getSheetIdCorreus();
    document.getElementById('correus-no-sheet').classList.toggle('hidden', has);
    document.getElementById('correus-wizard').classList.toggle('hidden', !has);
    document.getElementById('correus-toolbar').classList.toggle('hidden', !has);
    if (has) loadOptions();
  }

  async function loadOptions() {
    const sheetId = State.getSheetIdCorreus();
    if (!sheetId) return;
    if (!alumnes.length && !plantilles.length) {
      document.getElementById('correus-wizard').innerHTML = '<div class="wizard-card">' + Util.skeletonCards(3) + '</div>';
    }
    try {
      const [alumnesData, plantillesData] = await Promise.all([
        Api.call('getStudents', { sheetId: sheetId }),
        Api.call('getPlantilles', { sheetId: sheetId })
      ]);
      alumnes = alumnesData.alumnes;
      plantilles = plantillesData.plantilles;
      document.getElementById('correus-empty-notice').classList.toggle('hidden', plantilles.length !== 0);
      resetWizard();
      aplicarPreseleccio_();
    } catch (err) {
      preseleccioPendent = null;
      Util.showToast('Enviar correus: ' + err.message, 'error');
    }
  }

  async function onConfigurarFullNou() {
    const btn = document.getElementById('correus-configurar-full-btn');
    btn.disabled = true;
    try {
      const data = await Api.call('configurarFull', { sheetId: State.getSheetIdCorreus() });
      Util.showToast((data.canvis || []).join(' · ') || 'Full preparat.');
      loadOptions();
    } catch (err) {
      Util.showToast('No s\'ha pogut preparar el full: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  function resetWizard() {
    wizard = { step: 'alumne', alumneRow: null, items: [], adjunts: '', preview: [], origen: null };
    cercaAlumne = '';
    vistaProgramats = false;
    programatEditant = null;
    render();
  }

  function reload() { loadOptions(); }

  // ==== DES DEL DASHBOARD ("Enviar recordatori") ====

  // Paraules clau (sense accents ni majúscules) per trobar la plantilla que
  // correspon a cada motiu. Es comparen amb el nom de les plantilles del full.
  const PARAULES_MOTIU = {
    acord: ['ref 05', 'ref05', 'ref 06', 'ref06', 'acord'],
    hores: ['enregistrar hores', 'hores', 'quadern'],
    inici: ['contacte inicial', 'contacteinicial', 'inici'],
    altreConveni: ['altre conveni', 'prorroga'],
    seguiment: ['seguiment'],
    valoracio: ['valoracio final', 'valoracio']
  };

  function normalitzar_(text) {
    return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function prepararDesDeDashboard(encarrec) {
    preseleccioPendent = encarrec;
  }

  // Busca a "Enviament" l'alumne/a que ve del Dashboard (que és un altre
  // Sheet): primer pel correu, després pel nom exacte i, si no, per paraules
  // del nom (p. ex. "Marta Puig" ↔ "Marta Puig Serra"). Si n'hi ha cap o més
  // d'una, retorna null i l'usuari el tria a mà.
  function trobarAlumne_(nom, mail) {
    const mailN = normalitzar_(mail);
    if (mailN) {
      const perMail = alumnes.filter(function (a) { return normalitzar_(a.correuAlumne) === mailN; });
      if (perMail.length === 1) return perMail[0];
    }
    const nomN = normalitzar_(nom);
    if (!nomN) return null;
    const exactes = alumnes.filter(function (a) { return normalitzar_(a.nomAlumne) === nomN; });
    if (exactes.length === 1) return exactes[0];
    const paraules = nomN.split(' ');
    const perParaules = alumnes.filter(function (a) {
      const altres = normalitzar_(a.nomAlumne).split(' ');
      const curta = paraules.length <= altres.length ? paraules : altres;
      const llarga = curta === paraules ? altres : paraules;
      return curta.length >= 2 && curta.every(function (p) { return llarga.indexOf(p) !== -1; });
    });
    return perParaules.length === 1 ? perParaules[0] : null;
  }

  function suggerirPlantilla_(motius) {
    for (let i = 0; i < motius.length; i++) {
      const paraules = PARAULES_MOTIU[motius[i].clau] || [];
      for (let j = 0; j < paraules.length; j++) {
        const p = plantilles.find(function (pl) { return normalitzar_(pl.nom).indexOf(paraules[j]) !== -1; });
        if (p) return { plantilla: p, motiu: motius[i] };
      }
    }
    return null;
  }

  function aplicarPreseleccio_() {
    const encarrec = preseleccioPendent;
    preseleccioPendent = null;
    if (!encarrec) return;

    const alumne = trobarAlumne_(encarrec.nom, encarrec.mail);
    if (!alumne) {
      // Només la primera paraula: si a l'altre full està escrit diferent
      // (cognoms primer, sense segon cognom...), així encara surt a la llista.
      cercaAlumne = String(encarrec.nom || '').trim().split(/\s+/)[0] || '';
      wizard.origen = { avis: 'No he trobat "' + (encarrec.nom || '') + '" al full "Enviament" amb el mateix correu o nom. Tria\'l a la llista.' };
      render();
      return;
    }

    wizard.alumneRow = alumne.row;
    const suggerida = suggerirPlantilla_(encarrec.motius || []);
    if (suggerida) {
      wizard.items = [{ plantillaNom: suggerida.plantilla.nom, data: '' }];
      wizard.origen = { text: 'Suggerida: <strong>' + Util.escapeHtml(suggerida.plantilla.nom) + '</strong>, perquè ' + Util.escapeHtml(suggerida.motiu.text) + '. Pots canviar-la.' };
    } else {
      wizard.origen = { text: "No he trobat cap plantilla que encaixi amb la situació d'aquest alumne/a. Tria'n una." };
    }
    wizard.step = 'plantilla';
    render();
  }

  // ==== RENDER ====

  function render() {
    const root = document.getElementById('correus-wizard');
    if (vistaProgramats) {
      root.innerHTML = renderProgramatsPanel();
      wireProgramatsEvents();
      return;
    }
    root.innerHTML = '<div class="wizard-card">' + renderStepper() + renderStepBody() + '</div>';
    wireStepEvents();
  }

  function renderStepper() {
    return '<div class="wizard-stepper">' + STEP_ORDER.map(function (s, i) {
      const done = STEP_ORDER.indexOf(wizard.step) > i;
      const active = wizard.step === s;
      const cls = active ? 'active' : (done ? 'done' : '');
      return '<span class="wizard-step-badge ' + cls + '"><span class="wizard-step-icon">' + STEP_ICONS[s] + '</span>' + STEP_LABELS[s] + '</span>';
    }).join('<span class="wizard-step-arrow">›</span>') + '</div>';
  }

  function renderStepBody() {
    if (wizard.step === 'alumne') return renderAlumneStep();
    if (wizard.step === 'tutor') return renderTutorStep();
    if (wizard.step === 'plantilla') return renderPlantillaStep();
    if (wizard.step === 'adjunts') return renderAdjuntsStep();
    return renderConfirmarStep();
  }

  function renderAlumneStep() {
    if (!alumnes.length) {
      return '<p class="hint-text">Encara no hi ha alumnes al full "Enviament".</p>';
    }
    const filtrats = alumnes.filter(function (a) {
      return !cercaAlumne || a.nomAlumne.toLowerCase().indexOf(cercaAlumne.toLowerCase()) !== -1;
    });
    return '<div class="wizard-step">' +
      (wizard.origen && wizard.origen.avis ? '<p class="wizard-origen wizard-origen-avis">' + Util.escapeHtml(wizard.origen.avis) + '</p>' : '') +
      '<h3>Selecciona l\'alumne/a</h3>' +
      '<input id="w-cerca-alumne" type="text" class="wizard-search" placeholder="🔎 Cerca per nom..." value="' + Util.escapeHtml(cercaAlumne) + '">' +
      '<div class="wizard-list">' +
      (filtrats.length ? filtrats.map(function (a) {
        const tutorTxt = a.nomTutor ? ('Tutor/a: ' + a.nomTutor + (a.correuTutor ? ' (' + a.correuTutor + ')' : '')) : 'Sense tutor/a assignat';
        return '<div class="list-item" data-row="' + a.row + '">' +
          '<div class="list-item-title">' + Util.escapeHtml(a.nomAlumne) + '</div>' +
          '<div class="list-item-sub">' + Util.escapeHtml(tutorTxt) + '</div>' +
          '</div>';
      }).join('') : '<p class="hint-text">Cap alumne coincideix amb la cerca.</p>') +
      '</div>' +
      '</div>';
  }

  function renderTutorStep() {
    const alumne = alumnes.find(function (a) { return a.row === wizard.alumneRow; });
    if (!alumne) return '<p class="hint-text">Selecciona primer un alumne/a.</p>';
    return '<div class="wizard-step">' +
      '<button class="btn-link wizard-back" data-goto="alumne">← Canvia d\'alumne/a</button>' +
      '<h3>Dades del tutor/a d\'empresa</h3>' +
      '<p class="hint-text">Alumne/a: <strong>' + Util.escapeHtml(alumne.nomAlumne) + '</strong></p>' +
      '<div class="form-row"><label for="w-tutor-nom">Nom del tutor/a</label>' +
      '<input id="w-tutor-nom" type="text" value="' + Util.escapeHtml(alumne.nomTutor || '') + '"></div>' +
      '<div class="form-row"><label for="w-tutor-correu">Correu del tutor/a</label>' +
      '<input id="w-tutor-correu" type="email" value="' + Util.escapeHtml(alumne.correuTutor || '') + '"></div>' +
      '<button id="w-desar-tutor" class="btn-link">💾 Desa les dades del tutor/a</button> ' +
      '<button id="w-continuar-tutor" class="btn-primary">Continuar →</button>' +
      '<p id="w-tutor-resultat" class="hint-text"></p>' +
      '</div>';
  }

  function renderPlantillaStep() {
    const alumne = alumnes.find(function (a) { return a.row === wizard.alumneRow; });
    return '<div class="wizard-step">' +
      '<button class="btn-link wizard-back" data-goto="tutor">← Canvia el tutor/a</button>' +
      '<h3>Selecciona una o més plantilles</h3>' +
      (wizard.origen && wizard.origen.text ? '<p class="wizard-origen">✉️ ' + wizard.origen.text + '</p>' : '') +
      '<p class="hint-text">Alumne/a: <strong>' + Util.escapeHtml(alumne ? alumne.nomAlumne : '') + '</strong>' +
      (alumne ? ' · Tutor/a: ' + Util.escapeHtml(alumne.nomTutor || 'sense nom') + (alumne.correuTutor ? ' (' + Util.escapeHtml(alumne.correuTutor) + ')' : ' (sense correu)') : '') + '. ' +
      'Marca les plantilles que vulguis enviar; per a cadascuna pots triar quan (deixa la data buida per enviar-la ara mateix).</p>' +
      '<div class="wizard-list">' +
      plantilles.map(renderPlantillaItem).join('') +
      '</div>' +
      '<div id="w-editor-plantilla"></div>' +
      (wizard.items.length ? '<button id="w-continuar-plantilla" class="btn-primary">Continuar →</button>' : '') +
      '</div>';
  }

  function renderPlantillaItem(p) {
    const item = wizard.items.find(function (it) { return it.plantillaNom === p.nom; });
    const seleccionada = !!item;
    return '<div class="list-item plantilla-item' + (seleccionada ? ' list-item-selected' : '') + '">' +
      '<label class="plantilla-item-main">' +
      '<input type="checkbox" class="plantilla-check" data-plantilla="' + Util.escapeHtml(p.nom) + '"' + (seleccionada ? ' checked' : '') + '>' +
      '<span class="list-item-title">' + Util.escapeHtml(p.nom) + '</span>' +
      '<span class="destinatari-badge destinatari-' + destinatariClasse(p.destinatari) + '">' + Util.escapeHtml(DESTINATARI_LABELS[p.destinatari] || p.destinatari) + '</span>' +
      '<button type="button" class="btn-link plantilla-edit-btn" data-plantilla="' + Util.escapeHtml(p.nom) + '">✏️</button>' +
      '</label>' +
      (seleccionada
        ? '<div class="plantilla-item-date"><label>Quan? </label><input type="date" class="plantilla-date" data-plantilla="' + Util.escapeHtml(p.nom) + '" value="' + Util.escapeHtml(item.data || '') + '"><span class="hint-text"> (buit = ara mateix)</span></div>'
        : '') +
      '</div>';
  }

  function destinatariClasse(d) {
    if (d === 'alumnat') return 'alumnat';
    if (d === 'ambdós') return 'ambdos';
    return 'tutor';
  }

  function renderEditorPlantilla(p) {
    const destinatariMostrat = DESTINATARI_LABELS[p.destinatari] || 'Tutor/a';
    return '<div class="plantilla-editor">' +
      '<div class="form-row"><label>Destinatari</label>' +
      '<select id="w-editar-destinatari">' +
      ['Tutor/a', 'Alumnat', 'Ambdós'].map(function (opt) {
        return '<option value="' + opt + '"' + (opt === destinatariMostrat ? ' selected' : '') + '>' + opt + '</option>';
      }).join('') +
      '</select></div>' +
      '<div class="form-row"><label>Cos del correu</label>' +
      '<div id="w-editar-cos" class="cos-editable" contenteditable="true">' + p.cos + '</div></div>' +
      '<button id="w-desar-plantilla" class="btn-primary">Desa la plantilla</button> ' +
      '<button id="w-cancelar-editar" class="btn-link">Cancel·la</button>' +
      '</div>';
  }

  function renderAdjuntsStep() {
    return '<div class="wizard-step">' +
      '<button class="btn-link wizard-back" data-goto="plantilla">← Canvia de plantilles</button>' +
      '<h3>Adjunts (opcional)</h3>' +
      '<div class="form-row">' +
      '<label for="w-adjunts">Enllaços de Drive (separats per comes) — s\'adjuntaran a totes les plantilles seleccionades</label>' +
      '<input id="w-adjunts" type="text" placeholder="https://drive.google.com/..." value="' + Util.escapeHtml(wizard.adjunts) + '">' +
      '</div>' +
      '<button id="w-continuar-adjunts" class="btn-primary">Continuar →</button>' +
      '</div>';
  }

  function renderConfirmarStep() {
    const files = wizard.preview.map(function (p) {
      const chips = p.destinataris.length
        ? p.destinataris.map(function (d) { return '<span class="chip">' + Util.escapeHtml(d) + '</span>'; }).join('')
        : '<span class="chip chip-warning">cap destinatari vàlid</span>';
      const quan = p.data ? ('📅 ' + p.data) : '⚡ Ara mateix';
      return '<div class="confirmar-item">' +
        '<div class="confirmar-item-header"><strong>' + Util.escapeHtml(p.plantillaNom) + '</strong><span class="hint-text">' + quan + '</span></div>' +
        '<div class="chip-row">' + chips + '</div>' +
        '</div>';
    }).join('');

    return '<div class="wizard-step">' +
      '<button class="btn-link wizard-back" data-goto="adjunts">← Canvia adjunts</button>' +
      '<h3>Confirma i envia</h3>' +
      files +
      '<button id="w-enviar" class="btn-primary">Confirma els enviaments</button> ' +
      '<button id="w-cancelar" class="btn-link">Cancel·la i torna a l\'inici</button>' +
      '<p id="w-resultat" class="hint-text"></p>' +
      '</div>';
  }

  function renderProgramatsPanel() {
    const rows = programats.length
      ? programats.map(renderProgramatItem).join('')
      : '<p class="empty-text">No hi ha cap correu programat.</p>';
    const hiHaPendents = programats.some(function (p) { return p.estat === 'Pendent'; });
    return '<div class="wizard-card">' +
      '<button id="w-tancar-programats" class="btn-link wizard-back">← Torna a l\'assistent</button>' +
      '<h3>Correus programats</h3>' +
      (hiHaPendents
        ? '<p class="hint-text">Els pendents s\'envien automàticament cada dia a les 8:00. Si un ja hauria de sortir i no vols esperar, prem aquest botó.</p>' +
          '<button id="w-processar-ara" class="btn-primary">▶ Processa els pendents ara</button>'
        : '') +
      '<p id="w-processar-resultat" class="hint-text"></p>' +
      (programats.length
        ? '<div class="data-table programats-table">' +
          '<div class="data-table-head programat-row"><span>Destinatari</span><span>Plantilla · data</span><span>Estat</span></div>' +
          rows + '</div>'
        : rows) +
      '</div>';
  }

  // "2026-12-02" -> "02/12/2026" (si no té aquest format, es mostra tal qual).
  function formatDataCurta(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
    return m ? m[3] + '/' + m[2] + '/' + m[1] : String(iso);
  }

  function estatProgramatClasse(estat) {
    if (estat === 'Pendent') return 'pill-warn';
    if (estat === 'Enviat') return 'pill-success';
    return 'pill-danger';
  }

  function renderProgramatItem(p) {
    const editing = programatEditant === p.row;
    const potEditar = p.estat === 'Pendent';
    const dataTxt = editing
      ? '<input type="date" id="w-edit-data-' + p.row + '" value="' + Util.escapeHtml(p.data) + '">'
      : (p.data ? Util.escapeHtml(formatDataCurta(p.data)) : 'sense data (s\'envia en processar)');
    return '<div class="programat-row">' +
      '<div class="programat-cell"><div class="list-item-title">' + Util.escapeHtml(p.nomAlumne || '(sense nom)') + '</div></div>' +
      '<div class="programat-cell"><div class="programat-plantilla">' + Util.escapeHtml(p.plantillaNom || '(sense plantilla)') + '</div>' +
      '<div class="list-item-sub">' + dataTxt + '</div></div>' +
      '<div class="programat-cell programat-cell-end">' +
      '<span class="pill ' + estatProgramatClasse(p.estat) + '">' + Util.escapeHtml(p.estat) + '</span>' +
      (potEditar ? '<div class="programat-actions">' + (editing
        ? '<button class="btn-link" data-desar-prog="' + p.row + '">💾 Desa</button>' +
          '<button class="btn-link" data-cancelar-prog="' + p.row + '">Cancel·la</button>'
        : '<button class="icon-btn icon-btn-sm" title="Canvia la data" data-editar-prog="' + p.row + '">✏️</button>' +
          '<button class="icon-btn icon-btn-sm" title="Elimina" data-eliminar-prog="' + p.row + '">🗑️</button>') + '</div>' : '') +
      '</div>' +
      '</div>';
  }

  function wireProgramatsEvents() {
    const tancarBtn = document.getElementById('w-tancar-programats');
    if (tancarBtn) tancarBtn.addEventListener('click', function () { vistaProgramats = false; render(); });

    const processarBtn = document.getElementById('w-processar-ara');
    if (processarBtn) processarBtn.addEventListener('click', onProcessarAra);

    document.querySelectorAll('[data-editar-prog]').forEach(function (el) {
      el.addEventListener('click', function () { programatEditant = Number(el.dataset.editarProg); render(); });
    });
    document.querySelectorAll('[data-cancelar-prog]').forEach(function (el) {
      el.addEventListener('click', function () { programatEditant = null; render(); });
    });
    document.querySelectorAll('[data-desar-prog]').forEach(function (el) {
      el.addEventListener('click', function () { onDesarProgramat(Number(el.dataset.desarProg)); });
    });
    document.querySelectorAll('[data-eliminar-prog]').forEach(function (el) {
      el.addEventListener('click', function () { onEliminarProgramat(Number(el.dataset.eliminarProg)); });
    });
  }

  async function obrirProgramats() {
    vistaProgramats = true;
    programatEditant = null;
    await carregarProgramats();
  }

  async function carregarProgramats() {
    try {
      const data = await Api.call('getProgramats', { sheetId: State.getSheetIdCorreus() });
      programats = data.items;
      render();
    } catch (err) {
      Util.showToast('No s\'han pogut carregar els correus programats: ' + err.message, 'error');
    }
  }

  async function onDesarProgramat(row) {
    const input = document.getElementById('w-edit-data-' + row);
    const novaData = input ? input.value : '';
    try {
      await Api.call('updateProgramat', { sheetId: State.getSheetIdCorreus(), row: row, data: novaData });
      Util.showToast('Correu programat actualitzat.');
      programatEditant = null;
      await carregarProgramats();
    } catch (err) {
      Util.showToast('No s\'ha pogut actualitzar: ' + err.message, 'error');
    }
  }

  async function onEliminarProgramat(row) {
    if (!confirm('Segur que vols eliminar aquest correu programat?')) return;
    try {
      await Api.call('deleteProgramat', { sheetId: State.getSheetIdCorreus(), row: row });
      Util.showToast('Correu programat eliminat.');
      await carregarProgramats();
    } catch (err) {
      Util.showToast('No s\'ha pogut eliminar: ' + err.message, 'error');
    }
  }

  // Força ara mateix el mateix processament que fa el trigger diari
  // (blocs clàssics + cua "Programats"), sense esperar a les 8:00.
  async function onProcessarAra() {
    const btn = document.getElementById('w-processar-ara');
    const resultatEl = document.getElementById('w-processar-resultat');
    btn.disabled = true;
    resultatEl.textContent = 'Processant...';
    try {
      const data = await Api.call('processarEnviamentsAra', { sheetId: State.getSheetIdCorreus() });
      const problemes = data.problemes || [];
      resultatEl.textContent = problemes.length ? ('Fet amb incidències: ' + problemes.join(' | ')) : 'Fet: cap incidència.';
      Util.showToast(problemes.length ? 'Processat amb incidències' : 'Correus processats', problemes.length ? 'error' : undefined);
      await carregarProgramats();
    } catch (err) {
      resultatEl.textContent = 'Error: ' + err.message;
      Util.showToast('No s\'ha pogut processar: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // ==== EVENTS ====

  function wireStepEvents() {
    document.querySelectorAll('.wizard-back').forEach(function (btn) {
      btn.addEventListener('click', function () { wizard.step = btn.dataset.goto; render(); });
    });

    if (wizard.step === 'alumne') {
      // Sense alumnes al full no hi ha cercador (només un avís).
      const cercaInput = document.getElementById('w-cerca-alumne');
      if (cercaInput) cercaInput.addEventListener('input', Util.debounce(function (ev) {
        cercaAlumne = ev.target.value;
        render();
        document.getElementById('w-cerca-alumne').focus();
        const val = document.getElementById('w-cerca-alumne').value;
        document.getElementById('w-cerca-alumne').setSelectionRange(val.length, val.length);
      }, 150));
      document.querySelectorAll('#correus-wizard .wizard-list .list-item').forEach(function (el) {
        el.addEventListener('click', function () {
          wizard.alumneRow = Number(el.dataset.row);
          wizard.step = 'tutor';
          render();
        });
      });
    }

    if (wizard.step === 'tutor') {
      const continuarBtn = document.getElementById('w-continuar-tutor');
      if (continuarBtn) continuarBtn.addEventListener('click', function () { wizard.step = 'plantilla'; render(); });
      const desarBtn = document.getElementById('w-desar-tutor');
      if (desarBtn) desarBtn.addEventListener('click', onDesarTutor);
    }

    if (wizard.step === 'plantilla') {
      document.querySelectorAll('.plantilla-check').forEach(function (el) {
        el.addEventListener('change', function () { onTogglePlantilla(el.dataset.plantilla, el.checked); });
      });
      document.querySelectorAll('.plantilla-date').forEach(function (el) {
        el.addEventListener('change', function () { onCanviarDataPlantilla(el.dataset.plantilla, el.value); });
      });
      document.querySelectorAll('.plantilla-edit-btn').forEach(function (el) {
        el.addEventListener('click', function (ev) {
          ev.preventDefault();
          onEditarPlantilla(el.dataset.plantilla);
        });
      });
      const continuarBtn = document.getElementById('w-continuar-plantilla');
      if (continuarBtn) continuarBtn.addEventListener('click', function () { wizard.step = 'adjunts'; render(); });
    }

    if (wizard.step === 'adjunts') {
      document.getElementById('w-continuar-adjunts').addEventListener('click', onContinuarAdjunts);
    }

    if (wizard.step === 'confirmar') {
      document.getElementById('w-enviar').addEventListener('click', onEnviar);
      document.getElementById('w-cancelar').addEventListener('click', resetWizard);
    }
  }

  function onTogglePlantilla(nom, marcada) {
    if (marcada) {
      if (!wizard.items.some(function (it) { return it.plantillaNom === nom; })) {
        wizard.items.push({ plantillaNom: nom, data: '' });
      }
    } else {
      wizard.items = wizard.items.filter(function (it) { return it.plantillaNom !== nom; });
    }
    render();
  }

  function onCanviarDataPlantilla(nom, data) {
    const item = wizard.items.find(function (it) { return it.plantillaNom === nom; });
    if (item) item.data = data;
  }

  async function onDesarTutor() {
    const nomTutor = document.getElementById('w-tutor-nom').value.trim();
    const correuTutor = document.getElementById('w-tutor-correu').value.trim();
    const resultatEl = document.getElementById('w-tutor-resultat');
    try {
      await Api.call('updateAlumneTutor', {
        sheetId: State.getSheetIdCorreus(), alumneRow: wizard.alumneRow, nomTutor: nomTutor, correuTutor: correuTutor
      });
      const alumne = alumnes.find(function (a) { return a.row === wizard.alumneRow; });
      if (alumne) { alumne.nomTutor = nomTutor; alumne.correuTutor = correuTutor; }
      resultatEl.textContent = 'Dades del tutor/a desades.';
      Util.showToast('Dades del tutor/a desades.');
    } catch (err) {
      resultatEl.textContent = 'Error: ' + err.message;
      Util.showToast('No s\'han pogut desar les dades del tutor/a: ' + err.message, 'error');
    }
  }

  function onEditarPlantilla(nom) {
    const p = plantilles.find(function (pl) { return pl.nom === nom; });
    if (!p) return;
    const wrap = document.getElementById('w-editor-plantilla');
    wrap.innerHTML = renderEditorPlantilla(p);
    document.getElementById('w-desar-plantilla').addEventListener('click', function () { onDesarPlantilla(p); });
    document.getElementById('w-cancelar-editar').addEventListener('click', function () { wrap.innerHTML = ''; });
  }

  async function onDesarPlantilla(p) {
    const cos = document.getElementById('w-editar-cos').innerHTML;
    const destinatari = document.getElementById('w-editar-destinatari').value;
    try {
      await Api.call('updatePlantilla', { sheetId: State.getSheetIdCorreus(), plantillaNom: p.nom, cos: cos, destinatari: destinatari });
      Util.showToast('Plantilla desada.');
      const plantillesData = await Api.call('getPlantilles', { sheetId: State.getSheetIdCorreus() });
      plantilles = plantillesData.plantilles;
      render();
    } catch (err) {
      Util.showToast('No s\'ha pogut desar la plantilla: ' + err.message, 'error');
    }
  }

  async function onContinuarAdjunts() {
    wizard.adjunts = document.getElementById('w-adjunts').value.trim();
    try {
      const previews = await Promise.all(wizard.items.map(function (item) {
        return Api.call('previewCorreu', {
          sheetId: State.getSheetIdCorreus(), alumneRow: wizard.alumneRow, plantillaNom: item.plantillaNom
        }).then(function (data) {
          return { plantillaNom: item.plantillaNom, data: item.data, destinataris: data.destinataris || [] };
        });
      }));
      wizard.preview = previews;
      wizard.step = 'confirmar';
      render();
    } catch (err) {
      Util.showToast('No s\'ha pogut generar la previsualització: ' + err.message, 'error');
    }
  }

  async function onEnviar() {
    const resultatEl = document.getElementById('w-resultat');
    if (!confirm('Segur que vols confirmar aquests enviaments (' + wizard.items.length + ')?')) return;

    const btn = document.getElementById('w-enviar');
    btn.disabled = true;
    resultatEl.textContent = 'Processant...';

    try {
      const data = await Api.call('programarEnviaments', {
        sheetId: State.getSheetIdCorreus(),
        alumneRow: wizard.alumneRow,
        items: wizard.items,
        adjunts: wizard.adjunts
      });
      const parts = [];
      if (data.enviatsAra.length) parts.push('Enviats ara: ' + data.enviatsAra.join(', '));
      if (data.programats.length) parts.push('Programats: ' + data.programats.map(function (p) { return p.plantillaNom + ' (' + p.data + ')'; }).join(', '));
      if (data.errors.length) parts.push('Errors: ' + data.errors.map(function (e) { return e.plantillaNom + ' (' + e.error + ')'; }).join(', '));
      resultatEl.textContent = parts.join(' | ') || 'Cap acció realitzada.';
      Util.showToast(data.errors.length ? 'Fet amb errors' : 'Enviaments confirmats', data.errors.length ? 'error' : undefined);
    } catch (err) {
      resultatEl.textContent = 'Error: ' + err.message;
      Util.showToast('No s\'han pogut confirmar els enviaments: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  return { init: init, reload: reload, prepararDesDeDashboard: prepararDesDeDashboard };
})();
