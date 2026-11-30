# Gestor EE — funcionament pràctic

Aquesta web substitueix l'ús directe dels Google Sheets per gestionar les Estades d'Empresa (EE) de l'alumnat: un **Dashboard** per veure d'un cop d'ull en quin punt està cadascú, una graella (**Excel oficial**) per editar les dades sense obrir el Sheet, i un assistent (**Enviar correus**) per disparar els correus de seguiment amb plantilles.

No hi ha cap base de dades pròpia: **els Google Sheets són la font de veritat**. La web només hi llegeix i hi escriu via l'API d'Apps Script (`Code.gs`).

> Per als passos de desplegament (Apps Script, Script Properties, GitHub Pages), consulta `DEPLOY.md`. Aquest document explica només **com funciona la web un cop desplegada**.

## Els dos Google Sheets

El projecte fa servir **dos Sheets independents**, cadascun amb la seva pròpia caixa d'enllaç (es desen per separat al navegador, en `localStorage`). Totes dues caixes es troben juntes al diàleg **"Configuració"**, que s'obre amb la icona ⚙️ de la capçalera:

| Secció web | Sheet que fa servir | Què hi llegeix/escriu |
|---|---|---|
| Dashboard + Excel oficial | **Excel oficial** (el teu full real de seguiment, p. ex. "2n EAS A 24-25...") | Sempre la **primera pestanya**, sigui quin sigui el seu nom. La resta de pestanyes (INSTRUCCIONS, EMPRESES...) s'ignoren completament. |
| Enviar correus | **Enviament / Plantilles / Registre / Programats** | Els 4 fulls d'aquest segon Sheet (el darrer es crea sol la primera vegada que cal). |

Els dos enllaços són independents: pots tenir obert l'Excel oficial d'un grup i el Sheet de correus d'un altre sense que interfereixin.

---

## 1. Dashboard

Llegeix `getDashboard`, que processa la primera pestanya de l'Excel oficial fila a fila.

### Com s'agrupen les files en "alumnes"

A la fulla, les capçaleres són a la **fila 2** i les dades comencen a la **fila 3**. Un alumne pot ocupar **diverses files consecutives**, una per cada conveni/acord d'empresa que ha tingut. `agruparAlumnesRoster_` construeix un grup per alumne recorrent les files de dalt a baix:

- Si una fila té nom (columna A), **comença un grup nou** — o, si ja existia un grup amb exactament el mateix nom (en minúscules), **hi continua** (per si s'ha repetit el nom en lloc de deixar-lo en blanc).
- Si una fila **no té nom però té algun altre contingut**, es considera una **continuació** del grup obert just abans (un segon, tercer... conveni del mateix alumne).
- Una fila completament buida **tanca** el grup obert.

Per a cada grup es guarda:
- **`estat`**: sempre la **fila més avall** (l'última introduïda) — és la que es fa servir per a tot l'estat "actual" de l'alumne (pràctiques en curs, empresa, acord, quadern, nota final, fase del conveni...).
- **`totalHores`**: la **suma** de la columna "Hores realitzades" (columna **AC**, 29a de 30) de **totes** les files del grup.
- **`exempcio`**: l'últim valor no buit trobat a "Exempció (%)" entre totes les files del grup.

En altres paraules: l'**estat/fase mostrats** corresponen sempre al **conveni més recent**, però les **hores del quadern es sumen entre tots els convenis** que hagi tingut l'alumne.

### Tiles (targetes de resum)

| Tile | Condició |
|---|---|
| **Total alumnat** | Nombre de grups (alumnes). Surt el primer |
| **Actius** | Sense nota final, "Ha començat pràctiques" = SI i el conveni actual no ha acabat |
| **Pendents de documentació** | Actiu i l'acord (ref05/06) no és "Signat per tothom" |
| **Pendents de tancar** | Sense nota final, el conveni actual ja ha acabat i té les 515h completes. Només falta posar la nota |
| **Finalitzats** | La columna "Nota final" té algun valor |

Totes les tiles excepte "Total alumnat" són **clicables**: filtren la llista de sota (tornar a clicar-hi treu el filtre).

L'exempció no té tile pròpia: es veu com una pastilla morada ("Exempció: 50%") a la fila de l'alumne/a.

### Estat de cada alumne/a

A la dreta del nom surt una pastilla amb l'estat actual: **Actiu**, **Falta doc.** (actiu amb l'acord sense signar), **Pendent de tancar**, **Finalitzat** o **Sense pràctiques**.

**Què passa quan arriba la data final del conveni actual** (la "Data final" de l'última fila de l'alumne/a). El mateix dia encara compta com a pràctiques en curs; a partir de l'endemà:

| Situació | Estat |
|---|---|
| Té nota final | **Finalitzat** (la nota mana sempre) |
| Sense nota i amb les **515h completes** (comptant l'exempció) | **Pendent de tancar** |
| Sense nota i **li falten hores** | **Sense pràctiques**: deixa de comptar com a actiu i torna a l'estat inicial fins que tingui un conveni nou (una fila nova amb una data final futura) |
| Sense data final | Com sempre: actiu si "Ha començat pràctiques" és SI |

Tot això es calcula en llegir el Sheet: la web **no modifica** cap cel·la (per exemple, "Ha començat pràctiques" es queda en SI).

### Les dues barres de progrés de cada alumne

Cada targeta d'alumne mostra dues barres, una sota l'altra:

**1) Barra "Quadern"** — quantes hores porta fetes del quadern de pràctiques total.

- L'objectiu és sempre **515 hores** (l'exempció no el redueix).
- Si té una exempció concedida amb percentatge (**25%, 50% o 100%**), eixe percentatge de 515h es compta com a **hores ja fetes** ("hores de regal"), no com una reducció de l'objectiu: `horesExempcio = 515 × percentatge/100`. Per exemple, un 25% suma 128,75h fetes encara que l'alumne no hagi introduït cap hora real.
- Valors com "Sol·licitud enviada" o "Negativa" a "Exempció (%)" **no** sumen cap hora (es tracten com a 0%) fins que hi hagi un percentatge concret confirmat.
- Les **hores fetes** que es mostren són `totalHores + horesExempcio`, on `totalHores` és la suma de la columna AC ("Hores realitzades") de tots els convenis de l'alumne.
- La barra mostra "fetes / 515h" i, si en falten, "falten Xh"; en arribar (o passar) les 515h es marca com a completa (color diferent) — amb 100% d'exempció, per tant, ja surt "complet" encara que no s'hagi introduït cap hora real.

**2) Barra "Acord (ref05/06)"** — en quin punt està el tràmit d'acord i pla d'activitats del conveni **més recent** (l'última fila del grup), segons la columna "Acord (ref05) i pla activitats (ref06)":

```
(Pendent)  →  He enviat el circuit  →  Signat per tothom
```

La barra omple `índex_fase / (total_fases − 1)`: **buida** a "(Pendent)" (fase 0, incloent una cel·la buida o un valor no reconegut), **taronja** a les fases intermèdies, i **verda i plena** a l'última fase ("Signat per tothom" — l'acord ja està tancat). **Important**: aquesta fase és sempre la del **conveni més recent**, no un resum de tots els convenis — si un alumne ja ha tancat un primer conveni i n'ha començat un segon, la barra reflecteix el segon.

Les fases d'aquesta barra estan definides a `FASES_ACORD` (Code.gs), en el mateix ordre que les opcions de la columna "Acord (ref05) i pla activitats (ref06)" a `ROSTER_COLUMNS`. Si algun dia canvies les opcions d'aquesta columna, cal actualitzar **totes dues llistes** perquè coincideixin — i també la condició de la tile "Pendents de documentació", que compara l'acord amb el valor final ("Signat per tothom").

### Botó "Enviar recordatori"

En desplegar un alumne/a, el botó **✉️ Enviar recordatori** obre "Enviar correus" directament al pas de plantilles, amb l'alumne/a ja triat i una plantilla suggerida segons la seva situació (pendent de tancar → "Valoració final", conveni acabat amb hores pendents → "Altre conveni" o "Pròrroga", acord sense signar → "Ref 05 i Ref 06", hores pendents → "Enregistrar hores", sense començar → "Contacte inicial", si no → "Seguiment"). La suggerència es busca per paraules clau al **nom** de les plantilles; si en canvies el nom i ja no les conté, l'assistent avisa i la tries a mà.

Com que el Dashboard i "Enviar correus" fan servir Sheets diferents, l'alumne/a es busca al full "Enviament" pel correu, després pel nom exacte i després per les paraules del nom (sense accents ni majúscules). Si no el troba, ho avisa i deixa la cerca preparada.

### Cercador d'alumnes

Al costat del títol "Alumnat" hi ha un camp de cerca per nom. Filtra en temps real la llista de targetes de sota i es pot combinar amb el filtre d'una tile (p. ex. "Actius" + escriure un nom per trobar-lo ràpid dins d'aquell subconjunt).

---

## 2. Excel oficial

Editor de la primera pestanya de l'Excel oficial (`getSheetData` / `updateCell` / `insertRow`), sense passar per la interfície de Google Sheets. Té dues vistes, que es trien amb el selector **Fitxes / Taula** (la tria es recorda en aquell navegador; per defecte, fitxes al mòbil i taula a l'ordinador):

- **Fitxes**: una fitxa per fila. En obrir-la, els 30 camps surten agrupats per temes (Alumne/a, Empresa i conveni, Documentació, Seguiment, Avaluació i tancament). Les files sense nom surten com "↳ Un altre conveni de …". Cada fitxa té el botó **"＋ Afegir un conveni a sota"**.
- **Taula**: la graella sencera, com al Sheet.

A dalt hi ha un **cercador per nom o empresa** que funciona a les dues vistes (inclou els convenis addicionals de l'alumne/a trobat).

Detalls de la vista de taula:

- **Capçalera, botó "+" i columna del nom fixes** (`position: sticky`, les dues primeres columnes) perquè es pugui fer scroll horitzontal per la resta de columnes sense perdre de vista de quin alumne es tracta.
- Cada columna es renderitza segons el seu **tipus**: `select` (desplegable), `data` (input de data) o `text` (cel·la editable en línia). Els canvis es desen a l'instant (`updateCell`) en editar/desseleccionar la cel·la, amb un flaix verd/vermell de confirmació.
- Cada fila té un botó **"+"** a la primera columna: insereix una fila buida just a sota (mateix mecanisme que "Insereix fila" de Sheets, que copia format i validacions). Serveix per afegir un **nou conveni** a un alumne existent: es deixa el nom en blanc perquè `agruparAlumnesRoster_` l'agrupi automàticament amb les files anteriors del mateix alumne.

No hi ha cap "configuració" que calgui executar sobre aquest Sheet: l'app hi llegeix/escriu directament respectant la seva pròpia estructura de 30 columnes.

### D'on surten les opcions dels desplegables

Per a cada columna `select`, `getSheetData` (`obtenirOpcionsValidacio_`) mira si la **fila 3** d'aquella columna té una Validació de dades pròpia configurada al Google Sheet (Dades → Validació de dades, tipus "llista d'un interval" o "llista d'elements"):

- **Si en té**, la web fa servir exactament eixes opcions al seu desplegable. Això vol dir que pots **afegir, treure o renombrar opcions directament al Sheet** (com feies abans de fer servir la web) i el canvi es reflecteix sol a la graella, sense tocar `Code.gs` ni tornar a desplegar res.
- **Si no en té** (o no es pot llegir per qualsevol motiu), es fa servir com a valor per defecte la llista fixada a `ROSTER_COLUMNS` dins de `Code.gs`.

**Important**: això només controla **quines opcions apareixen al desplegable**. Algunes columnes tenen, a més, lògica pròpia al Dashboard que espera un text concret:

| Columna | Lògica que en depèn |
|---|---|
| "Acord (ref05) i pla activitats (ref06)" | `FASES_ACORD` (barra de progrés) i la condició de la tile "Pendents de documentació" comparen amb els textos exactes de les opcions |
| "Exempció (%)" | `teExempcio_`/`parseExempcioPercent_` reconeixen "No aplica" i un percentatge (`25%`, etc.) |
| "Ha començat pràctiques" | `actiu` compara amb `'SI'` |
| "Nota final" | `finalitzat` és cert si la cel·la té qualsevol valor |

Si canvies el desplegable d'aquestes columnes concretes a Sheets (per exemple, renombrar "Signat per tothom"), el desplegable de la graella s'actualitzarà sol, però caldrà avisar perquè s'actualitzi també la lògica corresponent a `Code.gs` — si no, la tile o la barra de progrés poden deixar de reflectir bé la realitat (com ja va passar un cop). Per a la resta de columnes `select` (Renúncia, R02/R03, Agendes SBID, etc.), que no alimenten cap càlcul, pots editar-les lliurement a Sheets sense cap efecte secundari.

### Començar des d'un Google Sheets nou i buit

Si enganxes l'enllaç d'un Google Sheets completament nou (sense capçaleres ni dades), en lloc de la graella apareix un avís amb el botó **"🆕 Preparar aquest full nou per a l'ús amb la web"** (`configurarFullOficial`). En prémer'l:

- Escriu les 30 capçaleres de `ROSTER_COLUMNS` a la fila 2.
- Aplica els desplegables natius de Google Sheets a les columnes de tipus `select` (per si mai obres el full directament — la web sempre fa servir el seu propi desplegable i no en depèn).
- Afegeix una primera fila buida (fila 3) perquè ja hi hagi on prémer "+" i començar a introduir alumnat.

És idempotent i **no toca res si el full ja té capçaleres o dades**: només pensat per arrencar un full en blanc, mai per "reparar" un full real ja en ús.

---

## 3. Enviar correus

Aquesta secció és un **assistent (wizard) de 5 passos** sobre el segon Sheet ("Enviament" / "Plantilles" / "Registre" / "Programats"). Cada pas queda marcat com actiu/fet a la barra superior i es pot tornar enrere en qualsevol moment.

### Pas 1 — Alumne/a

Llista (amb cercador) de totes les files del full **"Enviament"** que tenen nom a la columna A (`getStudents`). En triar-ne un, es passa al pas següent.

### Pas 2 — Tutor/a

Mostra el nom i el correu del tutor/a d'empresa d'aquest alumne (columnes C/D d'"Enviament") i permet editar-los i desar-los (`updateAlumneTutor`) sense haver d'obrir el Sheet. Cal desar-ho abans de continuar si s'ha canviat res, ja que els placeholders del correu es generen amb aquestes dades.

### Pas 3 — Plantilles

Llista totes les plantilles definides al full **"Plantilles"** (`getPlantilles`, llegides a partir de la fila 5). Es poden **marcar diverses alhora**; per a cada una marcada apareix un selector de data ("Quan?" — buit = enviar-la ara mateix).

Cada plantilla mostra una etiqueta de **destinatari** (columna C de "Plantilles"): **Tutor/a**, **Alumnat** o **Ambdós** — determina a qui s'envia el correu (veure més avall).

El botó **✏️** obre un editor inline per a aquesta plantilla concreta (cos del correu editable i selector de destinatari); en desar (`updatePlantilla`) el canvi s'escriu directament al full "Plantilles" i afecta **tots** els futurs enviaments d'aquesta plantilla (no és un ajust puntual només per aquest alumne).

### Pas 4 — Adjunts

Un camp de text amb enllaços de Google Drive separats per comes, opcional. S'adjuntaran a **totes** les plantilles seleccionades en aquest enviament. Si algun enllaç no és vàlid, el correu s'envia igualment amb els adjunts que sí que s'han pogut resoldre (no es perden tots per un de trencat).

### Pas 5 — Confirmar

Es genera una previsualització (`previewCorreu` per a cada plantilla marcada) mostrant els destinataris finals resolts (correus reals) per a cadascuna, i si s'enviarà **ara mateix** o en la data programada. En confirmar (`programarEnviaments`):

- Les plantilles **sense data o amb data d'avui/passada** s'envien **a l'instant**.
- Les plantilles amb **data futura** es desen com una fila nova al full **"Programats"** amb estat "Pendent" (no es crea cap trigger individual — Apps Script només permet 20 triggers per projecte, així que totes les tasques programades comparteixen el mateix trigger diari).

### Com es resol el destinatari

Segons el camp "destinatari" de la plantilla (`resoldreDestinataris_`):

| Destinatari | Correus als quals s'envia |
|---|---|
| **Tutor/a** (per defecte) | Correu del tutor/a d'empresa (columna D) |
| **Alumnat** | Correu de l'alumne/a (columna B) |
| **Ambdós** | Els dos correus anteriors (dos enviaments separats) |

Si el correu necessari és buit, aquell destinatari es descarta sense error (però si **cap** dels dos té correu, l'enviament es registra com a error).

### Placeholders disponibles

Es poden fer servir tant a l'assumpte (definit a `Plantilles!B1`, comú a totes) com al cos de cada plantilla:

| Placeholder | Es substitueix per |
|---|---|
| `{{nombreAlumno}}` | Nom + cognoms de l'alumne/a (columnes A + Q d'"Enviament") |
| `{{correoAlumno}}` | Correu de l'alumne/a (columna B) |
| `{{nombreTutor}}` | Nom del tutor/a d'empresa (columna C) |
| `{{correoTutor}}` | Correu del tutor/a d'empresa (columna D) |
| `{{anyAcademic}}` | Any acadèmic actual, calculat sol (p. ex. "25-26"), amb tall a l'1 de setembre — mai cal tocar-lo a mà |

### El trigger diari i la cua "Programats"

Cada dia a les **8:00** s'executa automàticament la funció `enviament` (el mateix trigger que ja existia abans d'aquesta web — es conserva el nom de funció perquè el trigger instal·lat no es trenqui en actualitzar el codi). En cada execució:

1. Recorre el full "Enviament" buscant els **3 blocs clàssics** (Contacte inicial / Seguiment / Valoració final, columnes E-H / I-L / M-P): si la casella està marcada, hi ha plantilla indicada i la data (si n'hi ha) ja ha passat, envia el correu.
2. Recorre el full **"Programats"** buscant files amb estat "Pendent" la data de les quals ja ha arribat, i les envia amb el mateix mecanisme.
3. Si hi ha hagut algun problema (plantilla no trobada, adjunt invàlid, error d'enviament...), s'envia un **únic correu-resum** d'incidències a `TEACHER_NOTIFY_EMAIL` (o al propi compte si no s'ha configurat cap), en lloc d'un correu per cada error.

Aquest mateix mecanisme de trigger diari és el que processa, l'endemà o quan toqui, els enviaments que s'han programat amb data futura des del pas 5 de l'assistent.

**Important**: el trigger diari sap sobre quin Sheet ha de treballar a partir de l'Script Property **`ENVIAMENT_SHEET_ID`** (vegeu `DEPLOY.md`) — ha de contenir exactament el mateix `sheetId` que tens enganxat a la web d'"Enviar correus". Si aquesta propietat no està configurada, el trigger cau en el comportament antic (`SpreadsheetApp.getActiveSpreadsheet()`, és a dir, el Sheet al qual estigui físicament lligat el projecte d'Apps Script), que pot no coincidir amb el que fas servir a la web — en aquest cas el trigger s'executa "Completada" sense cap error a l'historial d'Execucions, però mirant un full equivocat, i els correus programats es queden "Pendents" per sempre en silenci. Configurar `ENVIAMENT_SHEET_ID` elimina aquesta ambigüitat.

### Veure, editar, cancel·lar o forçar l'enviament dels correus programats

A sobre de l'assistent hi ha el botó **"📅 Veure correus programats"**, que mostra tot el contingut del full "Programats" (`getProgramats`): alumne/a, plantilla, data prevista i estat (**Pendent** / **Enviat** / **Error: ...**).

- Els que encara estan **Pendents** es poden **editar** (✏️, per canviar la data prevista — `updateProgramat`) o **eliminar** (🗑️, amb confirmació — `deleteProgramat`, cancel·la l'enviament esborrant la fila del full).
- Els que ja s'han **enviat** o han donat **error** es mostren només de lectura (no té sentit reprogramar-los des d'aquí); per reintentar-ne un que ha fallat, torna a fer-lo des de l'assistent.
- Si hi ha algun pendent, apareix el botó **"▶ Processa els pendents ara"**: força el mateix processament que fa el trigger diari (blocs clàssics + cua "Programats"), però **directament sobre el sheetId enganxat al navegador**, sense dependre de si el trigger ja ha passat ni de a quin Sheet estigui lligat el projecte d'Apps Script. És la manera més ràpida de comprovar per què un correu "d'avui" encara no ha sortit: prem el botó i mira el missatge de resultat (si hi ha alguna incidència, es mostra allà mateix, en lloc de només al correu-resum de `TEACHER_NOTIFY_EMAIL`).

### Sincronització amb els 3 blocs clàssics

Si el nom d'una plantilla enviada (des de la web o pel trigger) coincideix —ignorant accents, majúscules i espais— amb "Contacte inicial", "Seguiment" o "Valoració final", en enviar-se correctament es **desmarca la casella i s'hi estampa la data** a les columnes clàssiques d'"Enviament" (E-P), exactament igual que si s'hagués marcat i disparat des del propi Sheet. Així la web i el flux antic (menú "Enviaments" del propi Sheet) es mantenen coherents encara que es facin servir barrejats.

### Registre

Cada intent d'enviament (èxit o error, un per destinatari) queda enregistrat al full **"Registre"**: data, hora, destinatari, assumpte, plantilla usada i estat ("OK" o "ERROR: ..."). És només de lectura des de la web (no hi ha cap acció per editar-lo); serveix d'historial per revisar qui ha rebut què i quan.

### Començar des d'un Google Sheets nou i buit

Igual que a "Excel oficial", si enganxes l'enllaç d'un Sheet completament nou i sense cap plantilla, apareix un avís amb el botó **"🆕 Preparar aquest full nou per a l'ús amb la web"** (reutilitza `configurarFullEnviament_`): crea els fulls "Enviament"/"Plantilles"/"Registre" si no existeixen, hi escriu les capçaleres i 3 plantilles d'exemple, i deixa l'assumpte base amb `{{anyAcademic}}`. També es pot llançar manualment des de l'editor d'Apps Script (funció `configurarFullEnviament`) — fa exactament el mateix.

---

## Autenticació

La web no té pantalla de login: s'entra directament al Dashboard. Però el servidor demana una **contrasenya** (`APP_PASSWORD`) a cada petició. La primera vegada que s'obre la web en un dispositiu surt un diàleg per escriure-la; es desa en aquell navegador sense caducitat i no es torna a demanar, tret que es canviï al servidor. També es pot canviar o esborrar des del diàleg de **Configuració** (⚙️).

A més, el servidor pot limitar-se als Sheets autoritzats (`ALLOWED_SHEET_IDS`). Vegeu la nota de seguretat completa a `DEPLOY.md`.

---

## Proves automàtiques

Les proves són a `tests/` i no necessiten instal·lar res (només Node.js 18 o més nou):

```
npm test
```

Comproven, entre altres coses:

- Els càlculs del Dashboard: agrupació de files en alumnes, hores i exempcions, fases de l'acord i comptadors de les tiles.
- Els correus: substitució de marcadors, any acadèmic, destinataris i blocs clàssics.
- La seguretat de l'API: contrasenya i Sheets permesos.
- Que els números de columna de la web (`COL_*` a `dashboard.js`) i les opcions de l'acord coincideixen amb `ROSTER_COLUMNS` de `Code.gs`. Si algun dia es mou una columna i no s'actualitza tot, aquesta prova falla.
- Que els fitxers de la web no tenen errors de sintaxi i que `index.html` els carrega tots.

GitHub les executa sol a cada canvi (pestanya **Actions** del repositori).
