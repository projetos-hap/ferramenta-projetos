# Como recuperar as ferramentas num computador novo

Atualizado em 07/12/2026.

As duas ferramentas ("Acompanhamento de Projetos" e "Acompanhe suas Demandas")
continuam no ar mesmo que o computador quebre: elas rodam no Cloudflare, e os dados
ficam nos bancos de lá. O que precisa ser recuperado é o **código** (para continuar
evoluindo) e a **memória do Claude** (o contexto das conversas).

As cópias ficam no OneDrive, em `Área de Trabalho/Backup Portal de Projeto` e em
`Área de Trabalho/Backups do Portal de Projetos`. Use sempre a data mais recente.

| Arquivo | O que é |
|---|---|
| `portal-projetos-AAAA-MM-DD.bundle` | código e histórico da ferramenta de projetos |
| `portal-demandas-AAAA-MM-DD.bundle` | código e histórico do portal de demandas |
| `dados-ferramentas-AAAA-MM-DD.json.gz` | dados cadastrados nas duas, sem senhas |
| `memoria-do-claude-AAAA-MM-DD.zip` | as anotações que o Claude lê no começo de cada conversa |

São guardadas as 4 cópias mais recentes de cada tipo.

## 1. Instalar o básico

- **Git** (git-scm.com) e **Node.js** versão LTS (nodejs.org)
- **Claude** (app para desktop), entrando com a mesma conta

## 2. Trazer o código de volta

Baixe os dois `.bundle` mais recentes.

Ferramenta de projetos, numa pasta fora do OneDrive (por exemplo `C:\Projetos`):

```
git clone portal-projetos-AAAA-MM-DD.bundle Ferramenta_Gestao_Projetos
cd Ferramenta_Gestao_Projetos
npm install
```

Portal de demandas, dentro de `Documents\Codex`:

```
git clone portal-demandas-AAAA-MM-DD.bundle acompanhe-demandas
```

Depois siga o `LEIA-ME.md` que vem dentro da pasta `acompanhe-demandas`.

## 3. Trazer a memória do Claude de volta

1. Abra o Claude no computador novo e comece uma conversa uma vez na pasta de
   trabalho (assim ele cria a pasta de projetos dele).
2. Descompacte o `memoria-do-claude-AAAA-MM-DD.zip` dentro de
   `C:\Users\<seu usuário>\.claude\projects\<pasta do projeto>\memory`.
   Se não souber qual é a pasta, peça ao Claude: "restaure minha memória a
   partir deste zip" e mostre onde o arquivo está.

## 4. Voltar a publicar

Para publicar mudanças no Cloudflare é preciso entrar na conta uma vez:

```
npx wrangler login
```

## Se o problema for perda de dados (e não do computador)

Não há restauração automática. Peça ao Claude para recuperar a partir do
`dados-ferramentas-AAAA-MM-DD.json.gz`, dizendo o que se perdeu. Nunca sobrescreva o
banco inteiro sem conferir antes. No portal de demandas, as senhas não são copiadas:
cada pessoa recuperada cria uma nova.
