# Tarr MobilTV stream és XMLTV

Node.js szolgáltatás a Tarr MobilTV csatornalistájához és élő streamjeihez. A Tarr API-ján keresztül M3U lejátszási listát és XMLTV műsorújságot ad ki.

## Dockeres futtatás

### Követelmények

- Docker Engine
- A Tarr MobilTV-hez tartozó felhasználónév és jelszó
- A Docker-gépről a Tarr MobilTV elérése
- A lejátszó eszközök számára elérhető IP-cím vagy hosztnév

### 1. Környezeti beállítások

Hozz létre egy `.env` fájlt a projekt gyökerében:

```dotenv
TARRUSER=your_tarr_username
TARRPASS=your_tarr_password
HOST=http://192.168.1.10:8080
PORT=8080
# Optional: TMDb v3 API key for programme posters
# TMDB_API_KEY=your_tmdb_v3_api_key
```

`TARRUSER` és `TARRPASS` kötelező. A `HOST` az a cím, amit a lejátszó elér a playlistben szereplő `/watch/...` linkekhez. A példában szereplő IP-címet cseréld a Docker-gép LAN-címére.

Ne állítsd a `HOST` értékét `localhost`-ra, ha a lejátszó másik gépen vagy konténeren fut: ott a `localhost` a lejátszó saját gépét jelenti.

A további változók opcionálisak:

| Változó | Alapérték | Leírás |
| --- | --- | --- |
| `URL` | `https://www.tarrmobiltv.hu/` | A Tarr MobilTV webhely címe |
| `PORT` | `8080` | A szolgáltatás portja |
| `HOST` | `http://localhost:8080` | A playlistekben használt, kliensek felől elérhető cím |
| `HEADLESS` | `true` | A Chromium headless módban fusson-e |
| `DATA_DIR` | `./data` | Az XMLTV-cache könyvtára; Dockerben `/app/data` |
| `TMDB_API_KEY` | nincs | Opcionális TMDb v3 API-kulcs a műsorplakátok kereséséhez |

TMDb-kulccsal a program a lekért műsornap első hat órájához keres plakátot (az aktuális napnál mostantól számított hat órában), legfeljebb 30 új műsorcímre. Csak pontos címegyezésnél ad képet az XMLTV-hez; a találatokat az XMLTV-cache megőrzi. A TMDb-kulcs beállítása után a `-tmdb` végű cache-fájlból szolgálja ki az EPG-t, így a korábbi, képek nélküli cache nem takarja el a plakátokat. A kulcs nélkül a szolgáltatás a Tarr EPG-t továbbra is képek nélkül adja ki.

Az alkalmazás a TMDb API-t használja, de a TMDb nem támogatja és nem tanúsítja. A TMDb előírásai szerinti attribúciót a megjelenítő felületen kell feltüntetni.

A `.env` fájl jelszót tartalmaz, ezért ne töltsd fel verziókezelőbe.

### 2. Image letöltése és indítás

A publikált image letöltése és a tartós XMLTV-cache volume létrehozása:

```sh
docker pull ghcr.io/shie1/tarrscraper:master
docker volume create tarrscraper-data
```

Indítás:

```sh
docker run -d \
  --name tarrscraper \
  --restart unless-stopped \
  --env-file .env \
  -p 8080:8080 \
  -e DATA_DIR=/app/data \
  -v tarrscraper-data:/app/data \
  ghcr.io/shie1/tarrscraper:master
```

A `master` tag a master ághoz tartozó publikált image-et jelöli. A Chromiumot a konténeren belül futtatja; a hostra nem kell külön böngészőt telepíteni.

A `tarrscraper-data` volume megőrzi a napi XMLTV-cache-t konténercsere és image-frissítés után is. Ezt ne töröld `docker volume rm` paranccsal, ha el akarod kerülni, hogy a szolgáltatás újra lekérje a műsoradatokat.

Ha nem a 8080-as portot használod, a `.env` `PORT` értékét és a `-p` mindkét portját állítsd hozzá. Például `PORT=8090` esetén: `-p 8090:8090`.

### Frissítés

```sh
docker pull ghcr.io/shie1/tarrscraper:master
docker stop tarrscraper
docker rm tarrscraper
```

Ezután futtasd újra a fenti `docker run` parancsot. A named volume megmarad a konténer törlésekor is.

### Helyi image build (opcionális)

Ha nem a publikált image-et szeretnéd használni, a projekt gyökerében futtasd:

```sh
docker build -t tarrscraper:local .
```

Az indítási példában a `ghcr.io/shie1/tarrscraper:master` image-nevet cseréld `tarrscraper:local` értékre.

### 3. Ellenőrzés és naplók

```sh
docker ps
docker logs -f tarrscraper
curl http://localhost:8080/health
```

Az image Docker healthcheckje a `/health` végpontot ellenőrzi.

## Végpontok

| Útvonal | Leírás |
| --- | --- |
| `/tv.m3u8` | M3U lejátszási lista a Tarr-csatornákkal |
| `/epg.xml` | XMLTV műsorújság az aktuális napra |
| `/epg.xml?day=1` | Műsorújság a következő napra |
| `/epg.xml?day=-1` | Műsorújság az előző napra |
| `/channels` | Elérhető csatornák JSON-listája |
| `/watch/:channelId` | Egy csatorna HLS playlistje; a `channelId` a `/channels` válaszából vehető |
| `/health` | Docker healthcheck |

Az XMLTV API a `day` értékére `-7` és `6` közötti napeltolást fogad el.

## Lekérdezési gyakoriság és cache

Az XMLTV fájl a `DATA_DIR` könyvtárba kerül, magyarországi naponként és lekért napeltolásonként. Az XMLTV-cache egy óránként frissül; ha nincs benne műsorbejegyzés, a program újra lekéri a Tarr-adatokat. Upstream hiba esetén a frissebb régi cache-et használja, ha létezik. A cache 14 napnál régebbi fájljait a program törli. A Tarr EPG API-jának csatornái 20-as csoportokban, sorosan töltődnek le, legalább egy másodperc szünettel. Upstream `429` válasznál a program figyelembe veszi a `Retry-After` fejlécet.

A csatornalista egy óráig, az élő lejátszás indításakor kapott stream URL csatornánként 30 percig cache-elődik. A HLS playlist ettől függetlenül minden `/watch/:channelId` kéréskor frissül.

Ez csökkenti a Tarr felé menő kérések számát, de a Tarr esetleges belső korlátozásaira nem ad garanciát. A szolgáltatást egy példányban futtasd, és a cache-volume-ot tartsd meg.

## Biztonsági megjegyzés

A végpontok nem kérnek külön alkalmazásszintű hitelesítést. A portot csak olyan hálózaton tedd elérhetővé, amelyben megbízol; internetes eléréshez használj tűzfalat és hitelesítést biztosító reverse proxyt.
