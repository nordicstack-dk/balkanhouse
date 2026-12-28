/**
 * The product grid's columns and gaps. In its own module so the server grid,
 * the loading skeleton and the shop's client-side endless list share one
 * definition without the client bundle importing the server-rendered cards.
 */
export const productGridClassName = 'grid grid-cols-2 gap-4 md:grid-cols-3 md:gap-5 lg:grid-cols-4'
