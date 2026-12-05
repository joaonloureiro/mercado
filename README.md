# Mercado — Lista de Compras ao Vivo + Alexa Custom Skill

App leve (1 container Node 22 + SQLite) para lista de compras compartilhada em tempo real (SSE), cálculo ao vivo do valor do carrinho no supermercado, autenticação nativa via Authentik OIDC e suporte a múltiplos itens via Alexa Custom Skill PT-BR.

## Desenvolvimento local

```sh
npm install
LOCAL_DEV_USER="João" SESSION_SECRET="dev-secret-change-me-1234" DATA_DIR="./data" npm start
```

Abra `http://localhost:3000`.

Use Node 22 e `npm ci` para reproduzir as dependências do lockfile. Os testes de integração usam bancos temporários, nunca o banco de produção: `npm test`.

## Histórico, orçamento e reposição

- **Histórico:** abra uma compra para consultar os itens salvos, suas quantidades, preços unitários, subtotais e quem os pegou. Itens sem preço continuam identificados como tal.
- **Orçamento:** defina o limite da compra em reais na lista ao vivo. O saldo considera os preços informados dos itens no carrinho e é compartilhado via SSE. Um aviso destaca itens sem preço; o saldo não representa o custo completo enquanto houver preços faltando. Limpar o campo remove o limite; finalizar a compra limpa o orçamento para a próxima visita.
- **Sugestões:** analisa compras finalizadas nos últimos 180 dias, identifica produtos em pelo menos duas datas e estima o intervalo de reposição pela mediana dos intervalos observados. A janela de seis meses permite manter observações de compras bimestrais quando a próxima reposição se aproxima; não é necessário esperar seis meses para começar a usar. Mostra reposições vencidas ou previstas para os próximos 14 dias, sem repetir produtos já na lista. Com pouco histórico, pode não haver sugestões. A previsão não mede estoque nem garante necessidade: cada item só é adicionado por confirmação, com quantidade e unidade da última compra.

O orçamento exige uma migração aditiva e idempotente: uma coluna nullable em `lists`. Antes do deploy, faça backup consistente do SQLite e defina a restauração (incluindo WAL/SHM quando aplicável). As compras antigas e seus snapshots não são reescritos. Para rollback de dados, restaure o backup com o serviço parado; um revert do código não restaura o banco. Nenhuma migração deve ser aplicada em produção apenas para validar a mudança local.

## Diagnóstico temporário da Alexa

Habilite explicitamente `ALEXA_DIAGNOSTICS=true` no ambiente do serviço somente durante a investigação. Os registros estruturados permitem distinguir chegada HTTP, rejeição de JSON/assinatura/timestamp/Skill ID/replay, validação concluída, falha de processamento e resposta HTTP enviada. Registram apenas campos permitidos (etapa, código fixo, status, duração e tipo conhecido de requisição), nunca corpo, cabeçalhos, mensagens arbitrárias de exceções, URLs de certificados, tokens ou identificadores pessoais.

Uma falha no simulador sem registro de chegada indica investigar as camadas anteriores à aplicação (endpoint configurado, TLS, Cloudflare e proxies); não prova sozinha qual delas falhou. Não desative a validação de assinatura para investigar. Depois do teste, remova a variável ou defina `false`. Testes locais de rejeição não substituem um pedido realmente assinado pela Alexa e a confirmação do resultado no app.

## Segredos para produção no homelab

O Stack Komodo no Beelink exige estes segredos, declarados em `contracts/secrets.toml` no repositório `homelab-beelink` e armazenados somente no arquivo SOPS criptografado usado pelo Komodo:

| Nome | Como provisionar |
| --- | --- |
| `AUTH_MERCADO_CLIENT_SECRET` | Segredo gerado pelo provider OIDC confidencial do Authentik. |
| `MERCADO_SESSION_SECRET` | 32 bytes aleatórios criptograficamente seguros, codificados como 64 caracteres hexadecimais minúsculos. |

Não registre os valores no Git, em `.env` versionado ou no chat. O Stack injeta os valores no container; `ALEXA_SKILL_ID` é configuração não secreta e não substitui esses segredos.

## Configurar a Alexa Custom Skill existente

O modelo de interação está em `alexa-skill/interaction-model-pt-BR.json`. Ele oferece inclusão de vários produtos numa frase (com quantidade/unidade) e leitura dos itens pendentes. Como a Skill já foi criada no console, não crie outra.

1. No [Alexa Developer Console](https://developer.amazon.com/alexa/console/ask), abra a Skill existente e confirme que o idioma do modelo é **Portuguese (BR)**.
2. Abra **Build → Interaction Model → JSON Editor**. Substitua o conteúdo pelo arquivo `alexa-skill/interaction-model-pt-BR.json`, clique **Save Model** e depois **Build Model**. Aguarde o build terminar sem erros.
3. Copie o **Skill ID** mostrado em **Skill Information** (`amzn1.ask.skill...`) e configure-o no serviço como `ALEXA_SKILL_ID`. Não coloque esse identificador em variáveis públicas ou no código-fonte; ele deve ser um valor de configuração no runtime.
4. O endpoint só pode ser configurado quando o serviço estiver implantado e acessível por HTTPS. Em **Build → Endpoint**, selecione **HTTPS** e informe `https://mercado.joaoloureiro.dev.br/api/alexa`.
5. Selecione o tipo de certificado que corresponde ao certificado realmente servido pelo domínio: CA confiável ou wildcard assinado por CA confiável. Não use HTTP nem certificado autoassinado para publicação.
6. Em **Test**, habilite **Development** e teste:
   - “Alexa, peça para Meu Mercado adicionar arroz, farinha, feijão e mandioca.”
   - “Alexa, peça para Meu Mercado adicionar dois leites e três quilos de batata.”
   - “Alexa, pergunte para Meu Mercado o que tem na lista.”

**Segurança:** o endpoint valida a assinatura `Signature-256` e a cadeia do certificado Alexa com o ASK SDK oficial, rejeita pedidos com timestamp fora da tolerância de 150 segundos e exige correspondência exata de `ALEXA_SKILL_ID`. Não use um token na query string: a assinatura Alexa e o Skill ID são as verificações de origem. O endpoint público só deve ser configurado após o serviço estar implantado com HTTPS confiável. Depois, valide em **Test → Development** antes de habilitar/publicar a Skill.
