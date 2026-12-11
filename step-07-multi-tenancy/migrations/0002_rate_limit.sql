create table "rateLimit" ("id" text not null primary key, "key" text not null, "count" integer not null, "lastRequest" date not null);

create index "rateLimit_key_idx" on "rateLimit" ("key");
