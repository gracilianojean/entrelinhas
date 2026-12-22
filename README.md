# Entrelinhas

Aplicativo de notas em Markdown com links entre notas, busca, visualização, importação/exportação `.md`, modo claro/escuro e sincronização por conta Supabase.

## Requisitos

- Node.js 24 ou superior (usa `node:sqlite`)
- Um projeto Supabase com autenticação por e-mail/senha e a tabela de notas configurada

## Executar

Copie `.env.example` para `.env` e preencha os valores localmente. Não publique `.env` nem compartilhe as chaves do projeto.

```sh
cp .env.example .env
node --env-file=.env server.js
```

A aplicação fica em `http://localhost:4173` por padrão. As variáveis reconhecidas são `PORT`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` e, opcionalmente, `SUPABASE_REDIRECT_URL`.

No SQL Editor do Supabase, execute `supabase.sql` para criar `public.notes` e as políticas de Row Level Security. Configure a URL do aplicativo como URL do site e permita o endereço de recuperação de senha no Supabase Auth.

## Testes

```sh
node --test test/supabase-mock.test.js
```

O teste usa respostas simuladas; não precisa de credenciais de produção.
