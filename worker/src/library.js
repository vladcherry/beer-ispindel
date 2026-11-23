// Встроенные рецепты приложения (web/recipes) — воркеру они нужны для напоминаний по рецепту.
// Новый файл в библиотеке нужно добавить и сюда: scripts/check-recipes.mjs проверяет, что ничего не забыто.
import americanPaleAle from "../../web/recipes/american-pale-ale-classic.json";
import germanPils from "../../web/recipes/german-pils-classic.json";
import hefeweizen from "../../web/recipes/hefeweizen-classic.json";
import irishStout from "../../web/recipes/irish-stout-classic.json";
import saison from "../../web/recipes/saison-classic.json";
import witbier from "../../web/recipes/witbier-classic.json";

export const LIBRARY = Object.fromEntries([americanPaleAle, germanPils, hefeweizen, irishStout, saison, witbier].map((r) => [r.id, r]));
