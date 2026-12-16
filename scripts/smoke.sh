#!/usr/bin/env bash
# Перевірка розгорнутого Web App через curl. Замовлень НЕ змінює і журнал не чіпає:
# лише вхід, помилки, getBoard (читання), вихід.
#
# Запуск:
#   API_URL='https://script.google.com/macros/s/.../exec' PB_LOGIN=admin bash scripts/smoke.sh
# Пароль скрипт спитає сам (не показується і не зберігається). Потрібні curl і node.
set -u

: "${API_URL:?Вкажіть API_URL — адресу Web App (…/exec)}"
LOGIN="${PB_LOGIN:-}"
if [ -z "$LOGIN" ]; then read -r -p "Логін: " LOGIN; fi
if [ -z "${PB_PASSWORD:-}" ]; then read -r -s -p "Пароль: " PB_PASSWORD; echo; fi
export PB_PASSWORD

FAILS=0
post() { curl -sS -L -H 'Content-Type: text/plain;charset=utf-8' --data-binary "$1" "$API_URL"; }
jget() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let o;try{o=JSON.parse(s)}catch(e){process.stdout.write("<не JSON>");return}const v=process.argv[1].split(".").reduce((a,k)=>a==null?a:a[k],o);process.stdout.write(v==null?"":typeof v==="object"?JSON.stringify(v):String(v))})' "$1"; }
jbody() { node -e 'const o=JSON.parse(process.argv[1]);if(o.password==="$PW")o.password=process.env.PB_PASSWORD+(process.argv[2]||"");process.stdout.write(JSON.stringify(o))' "$1" "${2:-}"; }
check() { # check "назва" "очікуване" "фактичне"
  if [ "$2" = "$3" ]; then echo "✓ $1"; else echo "✗ $1 — очікувалось «$2», отримано «$3»"; FAILS=$((FAILS+1)); fi
}

R=$(curl -sS -L "$API_URL");                                     check "GET відповідає" "true" "$(echo "$R" | jget ok)"
R=$(post '{"action":"getBoard"}');                               check "getBoard без токена → auth" "auth" "$(echo "$R" | jget error)"
R=$(post '{"action":"getBoard","token":"invalid"}');             check "вигаданий токен → auth" "auth" "$(echo "$R" | jget error)"
R=$(post "$(jbody "{\"action\":\"login\",\"login\":\"$LOGIN\",\"password\":\"\$PW\"}" "-wrong")")
check "невірний пароль → bad_login" "bad_login" "$(echo "$R" | jget error)"
R=$(post "$(jbody "{\"action\":\"login\",\"login\":\"$LOGIN\",\"password\":\"\$PW\"}")")
check "вхід" "true" "$(echo "$R" | jget ok)"
TOKEN=$(echo "$R" | jget data.token)
ROLE=$(echo "$R" | jget data.role)
echo "  роль: $ROLE, діє до $(echo "$R" | jget data.expires_at)"

R=$(post "{\"action\":\"me\",\"token\":\"$TOKEN\"}");           check "me" "true" "$(echo "$R" | jget ok)"
if [ "$ROLE" = "manager" ]; then
  R=$(post "{\"action\":\"getBoard\",\"token\":\"$TOKEN\"}");   check "керівник: getBoard → forbidden" "forbidden" "$(echo "$R" | jget error)"
else
  R=$(post "{\"action\":\"getBoard\",\"token\":\"$TOKEN\",\"refresh\":true}")
  check "getBoard" "true" "$(echo "$R" | jget ok)"
  echo "  доступні: $(echo "$R" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const d=JSON.parse(s).data;console.log(d.available.map(x=>x.number+(x.from_previous?"("+x.month+")":"")).join(", ")||"—");console.log("  на паузі: "+(d.paused.map(x=>x.number).join(", ")||"—")+"; у роботі: "+(d.active?d.active.number:"—")+"; помилка журналу: "+(d.journalError||"немає"))})')"
fi
R=$(post "{\"action\":\"getOrder\",\"token\":\"$TOKEN\",\"order_key\":\"NOPE/Д0\"}"); check "getOrder неіснуючого → not_found" "not_found" "$(echo "$R" | jget error)"
R=$(post "{\"action\":\"nope\",\"token\":\"$TOKEN\"}");         check "невідома дія → validation" "validation" "$(echo "$R" | jget error)"
R=$(post 'not json');                                            check "не JSON → validation" "validation" "$(echo "$R" | jget error)"
R=$(post "{\"action\":\"logout\",\"token\":\"$TOKEN\"}");       check "вихід" "true" "$(echo "$R" | jget ok)"
R=$(post "{\"action\":\"me\",\"token\":\"$TOKEN\"}");           check "токен після виходу → auth" "auth" "$(echo "$R" | jget error)"

echo
if [ "$FAILS" -eq 0 ]; then echo "Усі перевірки пройдено"; else echo "Не пройдено: $FAILS"; exit 1; fi
